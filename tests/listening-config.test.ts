import { describe, expect, it } from "vitest";
import {
  BLIND_ID_ITEMS,
  getListeningCase,
  RHYTHM_PAIR_ITEMS,
  shuffledOptions,
} from "@/lib/eval/listening-config";
import { getSketchFixture } from "@/lib/presets/catalog";

describe("Blind human listening test protocol config", () => {
  it("defines 10 valid 4-choice blind identification items referencing real cases", () => {
    expect(BLIND_ID_ITEMS).toHaveLength(10);
    for (const item of BLIND_ID_ITEMS) {
      expect(getListeningCase(item.caseId)).toBeDefined();
      const opts = shuffledOptions(item, 42);
      expect(opts).toHaveLength(4);
      expect(new Set(opts).size).toBe(4);
      expect(opts).toContain(item.correctPrompt);
    }
  });

  it("shuffles options deterministically per seed", () => {
    const a = shuffledOptions(BLIND_ID_ITEMS[0], 12345);
    const b = shuffledOptions(BLIND_ID_ITEMS[0], 12345);
    expect(a).toEqual(b);
  });

  it("defines 3 vocal sketch rhythm pairs with valid cases and sketch fixtures", () => {
    expect(RHYTHM_PAIR_ITEMS).toHaveLength(3);
    for (const pair of RHYTHM_PAIR_ITEMS) {
      expect(getListeningCase(pair.caseId)).toBeDefined();
      expect(getSketchFixture(pair.sketchId)).toBeDefined();
    }
  });
});
