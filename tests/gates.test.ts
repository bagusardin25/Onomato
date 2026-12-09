import { describe, expect, it } from "vitest";
import { computeFeatures } from "@/lib/analysis/features";
import { gateA, gateB, gateC, repairBrief } from "@/lib/analysis/gates";
import { normalizePatch } from "@/lib/schema/patch";

const SR = 44100;

function makeTone(durSec: number, amp: number, freq = 600, fadeOutSec = 0.05, dc = 0): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  const fo = Math.round(SR * fadeOutSec);
  for (let i = 0; i < n; i++) {
    const env = fadeOutSec > 0 && i > n - fo ? Math.max(0, (n - i) / fo) : 1;
    out[i] = Math.sin((2 * Math.PI * freq * i) / SR) * amp * env + dc;
  }
  return out;
}

describe("Gates A, B, C & diagnostics", () => {
  it("Gate A detects feedback cycles, orphaned sources, and invalid bindings", () => {
    const cyclic = normalizePatch({
      name: "Cycle",
      durationSec: 1,
      nodes: [
        { id: "o", type: "oscillator" },
        { id: "f1", type: "biquad_filter" },
        { id: "f2", type: "biquad_filter" },
      ],
      connections: [
        { from: "o", to: "f1" },
        { from: "f1", to: "f2" },
        { from: "f2", to: "f1" },
        { from: "f2", to: "master" },
      ],
    });
    const resC = gateA(cyclic.patch!);
    expect(resC.pass).toBe(false);
    expect(resC.checks.find((c) => c.id === "acyclic")?.pass).toBe(false);

    const orphan = normalizePatch({
      name: "Orphan & bad binding",
      durationSec: 1,
      nodes: [
        { id: "o1", type: "oscillator" },
        { id: "o2", type: "noise" },
      ],
      connections: [{ from: "o1", to: "master" }],
      bindings: [{ source: "centroid", targetNodeId: "o1", depth: 1 }],
    });
    const resO = gateA(orphan.patch!);
    expect(resO.pass).toBe(false);
    expect(resO.checks.find((c) => c.id === "routing")?.pass).toBe(false);
    expect(resO.checks.find((c) => c.id === "references")?.pass).toBe(false);
  });

  it("normalizePatch clamps unsafe DSP bounds and logs clamps", () => {
    const res = normalizePatch({
      name: "Extreme",
      durationSec: 99,
      nodes: [
        { id: "o", type: "oscillator", freqStart: 50000 },
        { id: "f", type: "biquad_filter", q: 100 },
        { id: "d", type: "delay", feedback: 0.99 },
      ],
      connections: [
        { from: "o", to: "f" },
        { from: "f", to: "d" },
        { from: "d", to: "master" },
      ],
    });
    expect(res.patch).not.toBeNull();
    expect(res.patch!.durationSec).toBe(6);
    expect(res.clamps.length).toBeGreaterThanOrEqual(4);
    expect(gateA(res.patch!, res.clamps).pass).toBe(true);
  });

  it("Gate B catches silence, quiet-threshold exemption, clipping, DC offset, and clicky cutoffs", () => {
    const basePatch = normalizePatch({
      name: "Test",
      durationSec: 0.5,
      nodes: [{ id: "o", type: "oscillator" }],
      connections: [{ from: "o", to: "master" }],
    }).patch!;

    // Effectively silent (-50 dBFS) fails normal and quiet
    const silentF = computeFeatures([makeTone(0.5, 0.002)], SR);
    expect(gateB(basePatch, silentF, { quiet: false, loop: false }).pass).toBe(false);

    // -41 dBFS fails normal (-38 dBFS) but passes quiet (-46 dBFS)
    const quietF = computeFeatures([makeTone(0.5, 0.009)], SR);
    expect(gateB(basePatch, quietF, { quiet: false, loop: false }).pass).toBe(false);
    expect(gateB(basePatch, quietF, { quiet: true, loop: false }).pass).toBe(true);

    // Hard clipping fails
    const clip = makeTone(0.5, 1.5).map((v) => Math.max(-1, Math.min(1, v)));
    const clipF = computeFeatures([clip], SR);
    expect(gateB(basePatch, clipF, { quiet: false, loop: false }).checks.find((c) => c.id === "clipping")?.pass).toBe(false);

    // DC offset fails
    const dcF = computeFeatures([makeTone(0.5, 0.3, 600, 0.05, 0.1)], SR);
    expect(gateB(basePatch, dcF, { quiet: false, loop: false }).checks.find((c) => c.id === "dc")?.pass).toBe(false);

    // Abrupt ending fails non-loop, passes loop
    const clickF = computeFeatures([makeTone(0.5, 0.4, 600, 0)], SR);
    expect(gateB(basePatch, clickF, { quiet: false, loop: false }).checks.find((c) => c.id === "click")?.pass).toBe(false);
    expect(gateB(basePatch, clickF, { quiet: false, loop: true }).checks.find((c) => c.id === "click")?.pass).toBe(true);
  });

  it("Gate C verifies spectral/temporal targets and emits directional attack diagnostics", () => {
    const f = computeFeatures([makeTone(0.5, 0.4, 4000, 0.05)], SR);
    const passRes = gateC(
      f,
      { durationRangeSec: [0.3, 0.7], attackClass: "transient", spectralClass: "bright", characterClass: "tonal" },
      "rule",
    );
    expect(passRes.pass).toBe(true);

    const llmRes = gateC(
      f,
      { durationRangeSec: [0.3, 0.7], attackClass: "medium", spectralClass: "sub_dark", characterClass: "noisy" },
      "llm",
    );
    expect(llmRes.pass).toBe(false);
    expect(llmRes.title).toContain("LLM-declared");
    expect(llmRes.diagnostics.some((d) => d.includes("lengthen attackSec"))).toBe(true);

    const brief = repairBrief({
      pass: false,
      gates: [llmRes],
      features: f,
      targetSource: "llm",
      target: null,
      ruleId: null,
    });
    expect(brief.length).toBeGreaterThan(0);
  });
  it("Gate C hands timing to the voice when a sketch is present, but still checks timbre", () => {
    const f = computeFeatures([makeTone(0.5, 0.4, 4000, 0.05)], SR);
    const target = { durationRangeSec: [3, 5] as [number, number], attackClass: "swell" as const, spectralClass: "bright" as const, characterClass: "tonal" as const };
    expect(gateC(f, target, "rule").pass).toBe(false);
    const voiced = gateC(f, target, "rule", { voiceTiming: true });
    expect(voiced.pass).toBe(true);
    expect(voiced.checks.find((c) => c.id === "attack")?.label).toBe("Attack (from voice)");
    expect(voiced.diagnostics).toEqual([]);
    // Timbre is still the text's job.
    expect(gateC(f, { ...target, spectralClass: "sub_dark" }, "rule", { voiceTiming: true }).pass).toBe(false);
  });

  it("Gate C duration diagnostic names the source that stops too early", () => {
    const f = computeFeatures([makeTone(2.2, 0.4, 500, 0.5)], SR);
    const patch = normalizePatch({
      durationSec: 5.5,
      nodes: [
        { id: "osc1", type: "oscillator", waveform: "sine", freqStart: 500, durationSec: 0.5, level: 0.5 },
        { id: "env", type: "gain_envelope", attackSec: 1, holdSec: 2, decaySec: 1.5, sustainLevel: 0.7, releaseSec: 1.8 },
      ],
      connections: [{ from: "osc1", to: "env" }, { from: "env", to: "master" }],
    }).patch!;
    const res = gateC(f, { durationRangeSec: [3, 5], attackClass: "swell", spectralClass: "mid", characterClass: "tonal" }, "rule", { patch });
    const msg = res.diagnostics.find((d) => d.includes("active duration"))!;
    expect(msg).toContain("'osc1', ends at 0.50 s");
    expect(msg).toContain("envelopes alone cannot lengthen the sound");
  });
});
