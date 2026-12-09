import { describe, expect, it } from "vitest";
import { gateA } from "@/lib/analysis/gates";
import { LAB_CASES, resolveCasePatch } from "@/lib/presets/catalog";
import { autoFixPatch } from "@/lib/schema/autofix";
import { normalizePatch, type PatchInput } from "@/lib/schema/patch";

function fix(input: PatchInput) {
  const norm = normalizePatch(input);
  if (!norm.patch) throw new Error(norm.errors.join("; "));
  return autoFixPatch(norm.patch);
}

describe("autoFixPatch (deterministic repair of common LLM structural slips)", () => {
  it("leaves every valid hand-authored Lab patch untouched", () => {
    for (const c of LAB_CASES) {
      const { fixes, patch } = fix(resolveCasePatch(c));
      expect(fixes, c.id).toEqual([]);
      expect(gateA(patch).pass, c.id).toBe(true);
    }
  });

  it("renames a processor called 'master' into a bus without creating a cycle", () => {
    const { patch, fixes } = fix({
      durationSec: 1,
      nodes: [
        { id: "osc", type: "oscillator" },
        { id: "master", type: "gain_envelope" },
        { id: "verb", type: "reverb" },
      ],
      connections: [
        { from: "osc", to: "master" },
        { from: "master", to: "verb" },
        { from: "verb", to: "master" },
      ],
      bindings: [{ source: "envelope", targetNodeId: "master", depth: 1 }],
    });
    expect(fixes.some((f) => f.includes("Renamed node 'master'"))).toBe(true);
    expect(patch.connections).toEqual([
      { from: "osc", to: "master_bus" },
      { from: "master_bus", to: "verb" },
      { from: "verb", to: "master" },
    ]);
    expect(patch.bindings[0].targetNodeId).toBe("master_bus");
    expect(gateA(patch).pass).toBe(true);
  });

  it("maps common macro parameter names to real ones and drops impossible targets", () => {
    const { patch, fixes } = fix({
      durationSec: 1,
      nodes: [
        { id: "osc1", type: "oscillator" },
        { id: "bus", type: "gain_envelope" },
        { id: "flt", type: "biquad_filter" },
      ],
      connections: [
        { from: "osc1", to: "flt" },
        { from: "flt", to: "bus" },
        { from: "bus", to: "master" },
      ],
      macros: [
        { id: "pitch", label: "Pitch", targets: [{ nodeId: "osc1", param: "osc1.frequency", min: 200, max: 2000 }] },
        { id: "vol", label: "Volume", targets: [{ nodeId: "bus", param: "gain", min: 0.2, max: 1 }] },
        { id: "res", label: "Resonance", targets: [{ nodeId: "flt", param: "Resonance", min: 0.5, max: 8 }] },
        { id: "bad", label: "Wobble", targets: [{ nodeId: "osc1", param: "wobble", min: 0, max: 1 }] },
        { id: "ghost", label: "Ghost", targets: [{ nodeId: "nope", param: "level", min: 0, max: 1 }] },
      ],
    });
    const params = Object.fromEntries(patch.macros.map((m) => [m.id, m.targets.map((t) => t.param)]));
    expect(params).toEqual({ pitch: ["freqStart"], vol: ["peakGain"], res: ["q"] });
    expect(fixes.some((f) => f.includes("Removed macro 'Wobble'"))).toBe(true);
    expect(fixes.some((f) => f.includes("Removed macro 'Ghost'"))).toBe(true);
    expect(gateA(patch).pass).toBe(true);
  });

  it("retargets contour bindings to compatible nodes, or drops them", () => {
    const { patch, fixes } = fix({
      durationSec: 1.5,
      nodes: [
        { id: "osc1", type: "oscillator", level: 0.4 },
        { id: "fm1", type: "fm_operator", level: 0.2 },
        { id: "flt", type: "biquad_filter" },
        { id: "bus", type: "gain_envelope" },
        { id: "dly", type: "delay" },
      ],
      connections: [
        { from: "osc1", to: "flt" },
        { from: "fm1", to: "flt" },
        { from: "flt", to: "bus" },
        { from: "bus", to: "dly" },
        { from: "dly", to: "master" },
      ],
      bindings: [
        { source: "centroid", targetNodeId: "dly", depth: 1 },
        { source: "pitch", targetNodeId: "bus", depth: 1 },
        { source: "onsets", targetNodeId: "bus", depth: 1 },
      ],
    });
    expect(patch.bindings).toEqual([
      { source: "centroid", targetNodeId: "flt", depth: 1 },
      { source: "pitch", targetNodeId: "osc1", depth: 1 },
    ]);
    expect(fixes.some((f) => f.startsWith("Removed 'onsets' binding"))).toBe(true);
    expect(gateA(patch).pass).toBe(true);
  });

  it("drops edges to missing nodes and reattaches the stranded chain so it is still heard", () => {
    const { patch, fixes } = fix({
      durationSec: 1,
      nodes: [
        { id: "rain", type: "granular_burst" },
        { id: "tin", type: "modal_resonator" },
        { id: "hp", type: "biquad_filter" },
        { id: "bus", type: "gain_envelope" },
        { id: "wobble", type: "lfo", targetNodeId: "gone", targetParam: "frequency" },
      ],
      connections: [
        { from: "rain", to: "hp" },
        { from: "hp", to: "tin_filter" },
        { from: "tin", to: "bus" },
        { from: "bus", to: "master" },
        { from: "wobble", to: "bus" },
      ],
    });
    expect(patch.nodes.map((n) => n.id)).not.toContain("wobble");
    expect(patch.connections).toContainEqual({ from: "hp", to: "bus" });
    expect(patch.connections).not.toContainEqual({ from: "hp", to: "tin_filter" });
    expect(fixes.length).toBeGreaterThanOrEqual(3);
    expect(gateA(patch).pass).toBe(true);
  });
});
