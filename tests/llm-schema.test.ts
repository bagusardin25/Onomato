import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  finalizeLlmPatchResponse,
  LlmPatchResponseSchema,
  toAcousticTarget,
  type LlmPatchResponse,
} from "@/lib/llm/schemas";

/**
 * Regression guard for a bug that unit tests with a mocked model could not see:
 * live Gemini rejected the structured-output schema (a tuple → "items must be a
 * boolean or an object"; size limits → "too many states for serving"), so every
 * real generation failed. The LLM-facing schema must stay free of both.
 */
function collectViolations(node: unknown, path: string, out: string[]) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => collectViolations(v, `${path}[${i}]`, out));
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  for (const key of ["prefixItems", "minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) {
    if (key in obj) out.push(`${path}.${key}`);
  }
  if (Array.isArray(obj.items)) out.push(`${path}.items (tuple form)`);
  for (const [k, v] of Object.entries(obj)) collectViolations(v, `${path}.${k}`, out);
}

describe("LLM structured-output schema (Gemini compatibility)", () => {
  it("contains no tuples and no size or range limits", () => {
    const json = z.toJSONSchema(LlmPatchResponseSchema);
    const violations: string[] = [];
    collectViolations(json, "$", violations);
    expect(violations).toEqual([]);
  });

  it("coerces the duration array into a sorted, clamped tuple", () => {
    const base = { attackClass: "transient", spectralClass: "bright", characterClass: "tonal" } as const;
    expect(toAcousticTarget({ ...base, durationRangeSec: [2, 0.5] }).durationRangeSec).toEqual([0.5, 2]);
    expect(toAcousticTarget({ ...base, durationRangeSec: [1.2] }).durationRangeSec).toEqual([1.2, 1.2]);
    expect(toAcousticTarget({ ...base, durationRangeSec: [] }).durationRangeSec).toEqual([0.2, 2]);
    expect(toAcousticTarget({ ...base, durationRangeSec: [0.001, 99] }).durationRangeSec).toEqual([0.05, 6]);
  });

  it("enforces the limits the schema cannot carry", () => {
    const node = { id: "o", type: "oscillator" as const };
    const raw: LlmPatchResponse = {
      patch: {
        name: "x".repeat(200),
        durationSec: 1,
        nodes: Array.from({ length: 40 }, (_, i) => ({ ...node, id: `o${i}` })),
        connections: [{ from: "o0", to: "master" }],
        macros: Array.from({ length: 9 }, (_, i) => ({
          id: `m${i}`,
          label: "L".repeat(50),
          value: 0.5,
          targets: Array.from({ length: 7 }, () => ({ nodeId: "o0", param: "level", min: 0, max: 1, curve: "linear" as const })),
        })),
      },
      acousticTarget: { durationRangeSec: [0.1, 1], attackClass: "transient", spectralClass: "mid", characterClass: "tonal" },
      designNotes: "n".repeat(900),
      isFundamentalLimit: false,
    };
    const v = finalizeLlmPatchResponse(raw);
    expect(v.patch.name.length).toBe(80);
    expect(v.patch.nodes.length).toBe(24);
    expect(v.patch.macros.length).toBe(6);
    expect(v.patch.macros[0].label.length).toBe(32);
    expect(v.patch.macros[0].targets.length).toBe(4);
    expect(v.designNotes.length).toBe(400);
  });
});
