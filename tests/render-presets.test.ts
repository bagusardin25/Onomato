import { describe, expect, it } from "vitest";
import { OfflineAudioContext } from "node-web-audio-api";
import { gateB } from "@/lib/analysis/gates";
import { verifyPatch } from "@/lib/pipeline/verify";
import { LAB_CASES, resolveCasePatch } from "@/lib/presets/catalog";

(globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }).OfflineAudioContext =
  OfflineAudioContext;

function gateOf(report: Awaited<ReturnType<typeof verifyPatch>>["report"], id: "A" | "B" | "C" | "D") {
  const g = report.gates.find((x) => x.gate === id);
  if (!g) throw new Error(`Missing Gate ${id}`);
  return g;
}

describe("Headless render & verification of all 15 Lab cases", () => {
  for (const c of LAB_CASES.filter((x) => x.num <= 6)) {
    it(`Case #${c.num} (${c.id}): typical text-only case passes Gates A, B, and C`, async () => {
      const res = await verifyPatch(resolveCasePatch(c), {
        prompt: c.prompt,
        declaredTarget: c.declaredTarget ?? null,
      });
      expect(res.report.pass, res.report.gates.flatMap((g) => g.diagnostics).join(" | ")).toBe(true);
      expect(res.report.targetSource).toBe("rule");
      expect(gateOf(res.report, "D").skipped).toBe(true);
    });
  }

  it("Case #7 (vocal-pew): vocal sketch laser passes Gates A–D using dry/pre-FX pass", async () => {
    const c = LAB_CASES.find((x) => x.id === "vocal-pew")!;
    const res = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt });
    expect(res.report.pass, res.report.gates.flatMap((g) => g.diagnostics).join(" | ")).toBe(true);
    const d = gateOf(res.report, "D");
    expect(d.skipped).toBe(false);
    expect(d.pass).toBe(true);
    expect(d.note).toContain("dry/pre-FX");
    expect(d.checks.find((x) => x.id === "pitch")?.pass).toBe(true);
  });

  for (const id of ["color-purple", "anxious-elevator"] as const) {
    it(`Confusing case (${id}): passes Gates A–C with targetSource = "llm"`, async () => {
      const c = LAB_CASES.find((x) => x.id === id)!;
      const res = await verifyPatch(resolveCasePatch(c), {
        prompt: c.prompt,
        declaredTarget: c.declaredTarget ?? null,
      });
      expect(res.report.pass, res.report.gates.flatMap((g) => g.diagnostics).join(" | ")).toBe(true);
      expect(res.report.targetSource).toBe("llm");
    });
  }

  it("Case #10 (pin-drop): passes with quiet threshold (-46 dBFS) and would fail normal threshold (-38 dBFS)", async () => {
    const c = LAB_CASES.find((x) => x.id === "pin-drop")!;
    const res = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt });
    expect(res.report.pass, res.report.gates.flatMap((g) => g.diagnostics).join(" | ")).toBe(true);
    expect(res.report.features!.peakDbfs).toBeLessThan(-38);
    expect(res.report.features!.peakDbfs).toBeGreaterThan(-46);
    // Prove the quiet threshold is genuinely doing work
    const strictB = gateB(res.patch!, res.report.features!, { quiet: false, loop: false });
    expect(strictB.pass).toBe(false);
  });

  it("Case #11 (vocal-beatbox-rain): the voice owns timing, the text owns timbre, so the conflict resolves and all gates pass", async () => {
    const c = LAB_CASES.find((x) => x.id === "vocal-beatbox-rain")!;
    const res = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt });
    for (const g of ["A", "B", "C", "D"] as const) expect(gateOf(res.report, g).pass, `Gate ${g}`).toBe(true);
    const cGate = gateOf(res.report, "C");
    // The rain rule's 'medium' attack is superseded by the beatbox rhythm: shown as informational, checked in Gate D.
    // (Measured to the loudest hit, ~650 ms in, which is exactly why a single attack number misreads multi-hit sounds.)
    const attack = cGate.checks.find((ch) => ch.id === "attack")!;
    expect(attack.label).toBe("Attack (from voice)");
    expect(attack.pass).toBe(true);
    expect(cGate.note).toMatch(/vocal sketch/);
    expect(gateOf(res.report, "D").checks.find((ch) => ch.id === "rhythm")?.pass).toBe(true);
  });

  for (const [id, kind] of [
    ["speech-hello", "speech"],
    ["violin-bach", "acoustic_instrument"],
    ["coffee-shop", "semantic_crowd"],
  ] as const) {
    it(`Known failure (${id}): renders clean audio (A & B pass) and honestly flags "${kind}" limit`, async () => {
      const c = LAB_CASES.find((x) => x.id === id)!;
      const res = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt });
      expect(gateOf(res.report, "A").pass).toBe(true);
      expect(gateOf(res.report, "B").pass).toBe(true);
      expect(res.limits.isLikelyLimit).toBe(true);
      expect(res.limits.kind).toBe(kind);
    });
  }

  it("Case #15 (vocal-whisper): safely skips pitch binding and fails Gate D on noisy/low-SNR contour", async () => {
    const c = LAB_CASES.find((x) => x.id === "vocal-whisper")!;
    const res = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt });
    expect(gateOf(res.report, "A").pass).toBe(true);
    expect(gateOf(res.report, "B").pass).toBe(true);
    const d = gateOf(res.report, "D");
    expect(d.pass).toBe(false);
    expect(d.checks.find((x) => x.id === "sketch_snr")?.pass).toBe(false);
    expect(d.checks.find((x) => x.id === "pitch")?.expected).toBe("skipped");
  });
});
