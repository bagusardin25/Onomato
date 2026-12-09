import { describe, expect, it } from "vitest";
import { formatRecipes, RECIPES, selectRecipes, tokenize } from "@/lib/llm/recipes";
import { SFX_LIBRARY } from "@/lib/presets/catalog";

const ids = (prompt: string, sketch?: { voicedRatio: number }) => selectRecipes(prompt, { sketch }).map((m) => m.recipe.id);

describe("Few-shot recipe retrieval", () => {
  it("indexes every hand-authored, non-failure preset (library + Lab)", () => {
    expect(RECIPES.length).toBeGreaterThanOrEqual(SFX_LIBRARY.length + 10);
    expect(RECIPES.some((r) => r.id === "speech-hello")).toBe(false);
  });

  it("never returns a recipe for its own prompt (no answer leakage into Lab traces or repeated prompts)", () => {
    for (const r of RECIPES) {
      expect(ids(r.prompt), r.id).not.toContain(r.id);
      expect(ids(r.prompt, { voicedRatio: 0.6 }), r.id).not.toContain(r.id);
      expect(ids(`  ${r.prompt.toUpperCase()} `), r.id).not.toContain(r.id);
    }
  });

  it("finds the closest recipe by source words, not by modifiers", () => {
    expect(ids("coin")[0]).toBe("sfx-coin");
    expect(ids("bubbles popping underwater")[0]).toBe("sfx-bubble");
    expect(ids("Heavy leather boot stepping onto wet gravel")[0]).toBe("snow-footstep");
    expect(ids("cartoon bounce")[0]).toBe("sfx-jump");
    expect(ids("a soft, distant, quiet and slightly sharp sound")).toEqual([]);
  });

  it("stems sensibly: popping→pop, humming→hum, but spring stays spring", () => {
    expect(tokenize("popping humming stepping spring bubbles")).toEqual(["pop", "hum", "step", "spring", "bubble"]);
  });

  it("with a vocal sketch, always includes a recipe that shows contour bindings for that kind of voice", () => {
    expect(ids("zombie groan", { voicedRatio: 0.6 })).toContain("vocal-pew");
    expect(ids("zombie groan", { voicedRatio: 0.05 })).toContain("vocal-beatbox-rain");
    expect(ids("coin", { voicedRatio: 0.6 })).toEqual(["sfx-coin", "vocal-pew"]);
  });

  it("formats recipes as exact-field JSON, with bindings only when the request has a sketch", () => {
    const pew = selectRecipes("zombie groan", { sketch: { voicedRatio: 0.6 } });
    const textOnly = formatRecipes(pew, false);
    expect(textOnly).toContain('"carrierFreq"');
    expect(textOnly).not.toContain('"bindings"');
    expect(formatRecipes(pew, true)).toContain('"bindings"');
    expect(formatRecipes([], true)).toBe("");
  });
});
