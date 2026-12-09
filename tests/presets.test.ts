import { describe, expect, it } from "vitest";
import { gateA } from "@/lib/analysis/gates";
import { getSketchFixture, LAB_CASES, resolveCasePatch } from "@/lib/presets/catalog";
import { normalizePatch } from "@/lib/schema/patch";

describe("15 Lab cases schema, provenance & Gate A safety", () => {
  it("contains 15 cases (7 typical, 4 confusing, 4 failures) with unique IDs and numbers", () => {
    expect(LAB_CASES).toHaveLength(15);
    expect(LAB_CASES.filter((c) => c.category === "typical")).toHaveLength(7);
    expect(LAB_CASES.filter((c) => c.category === "confusing")).toHaveLength(4);
    expect(LAB_CASES.filter((c) => c.category === "failure")).toHaveLength(4);
    expect(new Set(LAB_CASES.map((c) => c.id)).size).toBe(15);
    expect(LAB_CASES.map((c) => c.num)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });

  it("every case normalizes with zero errors, zero clamps, and passes Gate A", () => {
    for (const c of LAB_CASES) {
      const resolved = resolveCasePatch(c);
      const norm = normalizePatch(resolved);
      expect(norm.errors, `Case #${c.num} (${c.id}) schema errors`).toEqual([]);
      expect(norm.clamps, `Case #${c.num} (${c.id}) unexpected clamps`).toEqual([]);
      expect(norm.patch).not.toBeNull();
      const a = gateA(norm.patch!, norm.clamps);
      expect(a.pass, `Case #${c.num} (${c.id}) Gate A diagnostics: ${a.diagnostics.join("; ")}`).toBe(true);
    }
  });

  it("ships labeled contour fixtures for cases 7, 11, and 15", () => {
    const pew = getSketchFixture("pew");
    expect(pew.source).toBe("synthetic-stand-in");
    expect(pew.sketch.voicedRatio).toBeGreaterThan(0.4);
    expect(pew.sketch.onsetsSec).toHaveLength(3);

    const beatbox = getSketchFixture("beatbox");
    expect(beatbox.source).toBe("synthetic-stand-in");
    expect(beatbox.sketch.onsetsSec).toHaveLength(4);

    const whisper = getSketchFixture("whisper");
    expect(whisper.source).toBe("synthetic-stand-in");
    expect(whisper.sketch.voicedRatio).toBeLessThan(0.15);
  });
});
