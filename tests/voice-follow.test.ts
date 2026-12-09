import { describe, expect, it } from "vitest";
import { OfflineAudioContext } from "node-web-audio-api";
import { verifyPatch } from "@/lib/pipeline/verify";
import { getSketchFixture } from "@/lib/presets/catalog";
import { autoFixPatch, ensureVoiceFollow } from "@/lib/schema/autofix";
import { normalizePatch, type PatchInput } from "@/lib/schema/patch";

(globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }).OfflineAudioContext =
  OfflineAudioContext;

/** Shaped like real gemini-2.5-flash output for "Laser ricochet" + a 3-syllable "pew" sketch:
 *  one short zap, an envelope that closes after 0.4 s, and no contour bindings. */
const SLOPPY_LASER: PatchInput = {
  name: "Laser zap",
  durationSec: 0.9,
  nodes: [
    { id: "zap", type: "fm_operator", carrierFreq: 2600, carrierEndFreq: 2400, modRatio: 1.5, modIndex: 2, modDecaySec: 0.3, startSec: 0, durationSec: 0.35, level: 0.35 },
    { id: "env", type: "gain_envelope", attackSec: 0.002, holdSec: 0.05, decaySec: 0.25, sustainLevel: 0.1, sustainSec: 0, releaseSec: 0.1, peakGain: 1 },
    { id: "verb", type: "reverb", decaySec: 0.6, wetMix: 0.15 },
  ],
  connections: [
    { from: "zap", to: "env" },
    { from: "env", to: "verb" },
    { from: "verb", to: "master" },
  ],
  macros: [{ id: "p", label: "Pitch", targets: [{ nodeId: "zap", param: "carrierFreq", min: 1200, max: 5000 }] }],
};

function info(id: "pew" | "beatbox") {
  const s = getSketchFixture(id).sketch;
  return { durationSec: s.durationSec, voicedRatio: s.voicedRatio, onsetsSec: s.onsetsSec };
}

async function gateD(patch: object, sketchId: "pew" | "beatbox", prompt: string) {
  const res = await verifyPatch({ ...patch, sketch: getSketchFixture(sketchId).runtimeSketch }, { prompt });
  return res.report.gates.find((g) => g.gate === "D")!;
}

describe("ensureVoiceFollow: the imitation reliably drives timing", () => {
  it("turns a one-shot LLM laser that fails Gate D into one that follows 'pew… pew-pew'", async () => {
    const base = autoFixPatch(normalizePatch(SLOPPY_LASER).patch!).patch;
    const before = await gateD(base, "pew", "Laser ricochet");
    expect(before.pass).toBe(false);

    const { patch, fixes } = ensureVoiceFollow(base, info("pew"));
    expect(patch.bindings.map((b) => b.source).sort()).toEqual(["envelope", "pitch"]);
    expect(fixes.some((f) => f.includes("extended 'zap'"))).toBe(true);
    expect(fixes.some((f) => f.includes("held envelope 'env' open"))).toBe(true);

    const after = await gateD(patch, "pew", "Laser ricochet");
    expect(after.diagnostics).toEqual([]);
    expect(after.pass).toBe(true);
  });

  it("binds onsets (not pitch) for an unvoiced beatbox rhythm on grain sources", async () => {
    const rain: PatchInput = {
      durationSec: 1,
      nodes: [
        { id: "drops", type: "granular_burst", grainCount: 120, spreadSec: 1, grainDurationSec: 0.012, freqMin: 2500, freqMax: 9000, densityCurve: "flat", level: 0.5 },
        { id: "bed", type: "noise", color: "pink", durationSec: 0.5, level: 0.4 },
        { id: "roof", type: "biquad_filter", filterType: "peaking", freqStart: 1800, q: 3, filterGainDb: 6 },
      ],
      connections: [
        { from: "drops", to: "roof" },
        { from: "bed", to: "roof" },
        { from: "roof", to: "master" },
      ],
      bindings: [{ source: "pitch", targetNodeId: "roof", depth: 1 }],
    };
    const base = normalizePatch(rain).patch!;
    const { patch, fixes } = ensureVoiceFollow(base, info("beatbox"));
    const sources = patch.bindings.map((b) => `${b.source}:${b.targetNodeId}`).sort();
    expect(sources).toEqual(["envelope:bed", "onsets:drops"]);
    expect(patch.nodes.find((n) => n.id === "drops")).toMatchObject({ densityCurve: "onsets" });
    expect(fixes.some((f) => f.includes("removed pitch binding"))).toBe(true);

    const after = await gateD(patch, "beatbox", "Rain on a tin roof");
    expect(after.checks.find((c) => c.id === "rhythm")?.pass).toBe(true);
  });

  it("flattens a fixed pitch sweep that fights the voice (real live gemini-3.5-flash-lite output)", async () => {
    // Failed Gate D pitch shape 4 repairs in a row (r = 0.29, -0.07, …, 0.56): the model kept its 1414→230 Hz dive.
    const live: PatchInput = {
      durationSec: 1.8,
      nodes: [
        { id: "osc_tone", type: "oscillator", waveform: "sawtooth", freqStart: 1414.2, freqEnd: 229.7, pitchCurve: "exp", pitchRampSec: 1.5, startSec: 0, durationSec: 1.5, level: 0.5 },
        { id: "mod_noise", type: "granular_burst", grainCount: 7, spreadSec: 1.5, grainDurationSec: 0.1, sourceType: "noise", freqMin: 2000, freqMax: 8000, densityCurve: "onsets", seed: 42, level: 0.31 },
        { id: "bus_env", type: "gain_envelope", attackSec: 0.005, holdSec: 1.495, decaySec: 0.001, sustainLevel: 1, sustainSec: 0, releaseSec: 0.05, peakGain: 0.7 },
        { id: "hp_fix", type: "biquad_filter", filterType: "highpass", freqStart: 2000, freqEnd: 2000, q: 0.707 },
      ],
      connections: [
        { from: "osc_tone", to: "bus_env" },
        { from: "mod_noise", to: "bus_env" },
        { from: "bus_env", to: "hp_fix" },
        { from: "hp_fix", to: "master" },
      ],
      bindings: [
        { source: "envelope", targetNodeId: "bus_env", depth: 1 },
        { source: "pitch", targetNodeId: "osc_tone", depth: 1 },
        { source: "onsets", targetNodeId: "mod_noise", depth: 1 },
      ],
    };
    const base = normalizePatch(live).patch!;
    const before = await gateD(base, "pew", "Laser ricochet");
    expect(before.checks.find((c) => c.id === "pitch")?.pass).toBe(false);

    const { patch, fixes } = ensureVoiceFollow(base, info("pew"));
    expect(fixes).toEqual([expect.stringContaining("flattened 'osc_tone' sweep 1414→230 Hz to 570 Hz")]);
    const osc = patch.nodes.find((n) => n.id === "osc_tone") as { freqStart: number; freqEnd: number };
    expect(osc.freqStart).toBeCloseTo(570, 0);
    expect(osc.freqEnd).toBe(osc.freqStart);
    expect((await gateD(patch, "pew", "Laser ricochet")).pass).toBe(true);
  });

  it("leaves a patch that already follows the voice alone", () => {
    const pew = normalizePatch({ ...SLOPPY_LASER }).patch!;
    const first = ensureVoiceFollow(pew, info("pew")).patch;
    expect(ensureVoiceFollow(first, info("pew")).fixes).toEqual([]);
  });
});
