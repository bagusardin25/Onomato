import { describe, expect, it } from "vitest";
import { OfflineAudioContext } from "node-web-audio-api";
import { applyMacros } from "@/lib/dsp/runtime";
import { verifyPatch } from "@/lib/pipeline/verify";
import { LAB_CASES, SFX_LIBRARY, getCase, resolveCasePatch } from "@/lib/presets/catalog";
import { autoFixPatch } from "@/lib/schema/autofix";
import { normalizePatch } from "@/lib/schema/patch";

(globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }).OfflineAudioContext =
  OfflineAudioContext;

describe("Hero game SFX library", () => {
  it("has unique ids and listening labels, and every preset is reachable by id", () => {
    const ids = [...SFX_LIBRARY, ...LAB_CASES].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const labels = SFX_LIBRARY.map((c) => c.listenLabel);
    expect(new Set(labels).size).toBe(labels.length);
    for (const c of SFX_LIBRARY) expect(getCase(c.id)).toBe(c);
  });

  for (const c of SFX_LIBRARY) {
    it(`${c.id}: passes Gates A–C at a consistent loudness, with nothing to auto-fix`, async () => {
      const norm = normalizePatch(resolveCasePatch(c));
      expect(norm.patch).toBeTruthy();
      expect(autoFixPatch(norm.patch!).fixes).toEqual([]);
      const res = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt, declaredTarget: c.declaredTarget ?? null });
      for (const g of res.report.gates.filter((x) => !x.skipped)) expect(g.pass, `Gate ${g.gate}`).toBe(true);
      expect(res.report.gates.find((g) => g.gate === "C")?.skipped).toBe(false);
      const peak = res.report.features!.peakDbfs;
      expect(peak).toBeGreaterThan(-9);
      expect(peak).toBeLessThan(-1.5);
    });
  }

  it("knobs start where each design sits: playing at default positions changes no parameter", () => {
    for (const c of [...SFX_LIBRARY, ...LAB_CASES]) {
      const p = normalizePatch(c.patch).patch!;
      expect(applyMacros(p).nodes, c.id).toEqual(p.nodes);
    }
  });
});
