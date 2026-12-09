import { z } from "zod";
import type {
  ContourBinding,
  Macro,
  NodeType,
  Patch,
  PatchNode,
  RuntimeSketch,
} from "@/lib/dsp/runtime";

export const NODE_TYPES = [
  "oscillator",
  "noise",
  "fm_operator",
  "modal_resonator",
  "sub_impact",
  "granular_burst",
  "biquad_filter",
  "gain_envelope",
  "waveshaper",
  "delay",
  "reverb",
  "lfo",
  "panner",
] as const satisfies readonly NodeType[];

export const SOURCE_NODE_TYPES: NodeType[] = [
  "oscillator",
  "noise",
  "fm_operator",
  "modal_resonator",
  "sub_impact",
  "granular_burst",
];

export const LIMITS = {
  minDurationSec: 0.05,
  maxDurationSec: 6,
  minFreq: 20,
  maxFreq: 20000,
  maxQ: 25,
  maxFeedback: 0.88,
  maxNodes: 24,
} as const;

type Params<K extends NodeType> = Omit<Extract<PatchNode, { type: K }>, "id" | "type">;

export const NODE_DEFAULTS: { [K in NodeType]: Params<K> } = {
  oscillator: {
    waveform: "sine",
    freqStart: 440,
    freqEnd: 440,
    pitchCurve: "exp",
    pitchRampSec: 0.1,
    detune: 0,
    startSec: 0,
    durationSec: 0.5,
    level: 0.5,
  },
  noise: { color: "white", seed: 1, density: 200, startSec: 0, durationSec: 0.5, level: 0.5 },
  fm_operator: {
    carrierFreq: 880,
    carrierEndFreq: 880,
    modRatio: 1.4,
    modIndex: 3,
    modDecaySec: 0.3,
    startSec: 0,
    durationSec: 0.6,
    level: 0.4,
  },
  modal_resonator: {
    baseFreq: 600,
    ratios: [1, 2.76, 5.4, 8.93],
    decays: [0.6, 0.4, 0.25, 0.15],
    amplitudes: [1, 0.6, 0.4, 0.25],
    strikeLevel: 0.3,
    strikeMs: 6,
    startSec: 0,
    level: 0.4,
  },
  sub_impact: { startFreq: 160, endFreq: 45, dropSec: 0.08, durationSec: 0.3, startSec: 0, level: 0.6 },
  granular_burst: {
    grainCount: 40,
    spreadSec: 0.3,
    grainDurationSec: 0.02,
    sourceType: "noise",
    freqMin: 800,
    freqMax: 6000,
    densityCurve: "decay",
    seed: 7,
    startSec: 0,
    level: 0.4,
  },
  biquad_filter: {
    filterType: "lowpass",
    freqStart: 2000,
    freqEnd: 2000,
    sweepSec: 0,
    q: 0.707,
    filterGainDb: 0,
  },
  gain_envelope: {
    delaySec: 0,
    attackSec: 0.005,
    holdSec: 0,
    decaySec: 0.3,
    sustainLevel: 0.2,
    sustainSec: 0,
    releaseSec: 0.2,
    peakGain: 1,
  },
  waveshaper: { curve: "soft_clip", drive: 4, mix: 0.5 },
  delay: { delaySec: 0.12, feedback: 0.3, dampingHz: 4000, wetMix: 0.3 },
  reverb: { decaySec: 1.2, dampingHz: 6000, preDelaySec: 0.01, wetMix: 0.25, seed: 11 },
  lfo: { rateHz: 5, depth: 50, waveform: "sine", targetNodeId: "", targetParam: "frequency" },
  panner: { pan: 0 },
};

const ENUMS: Record<string, readonly string[]> = {
  waveform: ["sine", "triangle", "sawtooth", "square"],
  pitchCurve: ["exp", "linear"],
  color: ["white", "pink", "brown", "crackle"],
  sourceType: ["noise", "sine"],
  densityCurve: ["flat", "front", "decay", "onsets"],
  filterType: ["lowpass", "highpass", "bandpass", "notch", "peaking", "lowshelf", "highshelf"],
  curve: ["soft_clip", "hard_clip", "fold", "bitcrush"],
  targetParam: ["frequency", "gain", "detune"],
};

const F: [number, number] = [LIMITS.minFreq, LIMITS.maxFreq];
const COMMON_BOUNDS: Record<string, [number, number]> = {
  freqStart: F,
  freqEnd: F,
  carrierFreq: F,
  carrierEndFreq: F,
  baseFreq: F,
  startFreq: F,
  endFreq: F,
  freqMin: F,
  freqMax: F,
  dampingHz: [200, 20000],
  q: [0.1, LIMITS.maxQ],
  feedback: [0, LIMITS.maxFeedback],
  durationSec: [0.005, LIMITS.maxDurationSec],
  startSec: [0, LIMITS.maxDurationSec],
  level: [0, 2],
  peakGain: [0, 2],
  sustainLevel: [0, 1],
  sustainSec: [0, 6],
  attackSec: [0.001, 6],
  holdSec: [0, 6],
  releaseSec: [0.001, 6],
  mix: [0, 1],
  wetMix: [0, 1],
  drive: [1, 50],
  pan: [-1, 1],
  rateHz: [0.1, 40],
  grainCount: [1, 300],
  spreadSec: [0, 6],
  grainDurationSec: [0.002, 0.5],
  modRatio: [0.05, 20],
  modIndex: [0, 50],
  modDecaySec: [0.005, 6],
  pitchRampSec: [0, 6],
  strikeLevel: [0, 2],
  strikeMs: [0.5, 50],
  density: [1, 5000],
  detune: [-2400, 2400],
  filterGainDb: [-40, 40],
  depth: [-5000, 5000],
  sweepSec: [0, 6],
  dropSec: [0.001, 6],
  preDelaySec: [0, 0.5],
  seed: [0, 4294967295],
};
const TYPE_BOUNDS: Partial<Record<NodeType, Record<string, [number, number]>>> = {
  delay: { delaySec: [0.005, 0.8] },
  gain_envelope: { delaySec: [0, 6], decaySec: [0.001, 6] },
  reverb: { decaySec: [0.1, 6] },
};

export const AttackClass = z.enum(["transient", "medium", "swell"]);
export const SpectralClass = z.enum(["sub_dark", "mid", "bright", "broadband"]);
export const CharacterClass = z.enum(["tonal", "percussive", "noisy", "hybrid"]);

export const AcousticTargetSchema = z.object({
  durationRangeSec: z.tuple([z.number(), z.number()]),
  attackClass: AttackClass,
  spectralClass: SpectralClass,
  characterClass: CharacterClass,
});
export type AcousticTarget = z.infer<typeof AcousticTargetSchema>;

export const RuntimeSketchSchema = z.object({
  hopSec: z.number(),
  durationSec: z.number(),
  envelope: z.array(z.number()),
  pitchCents: z.array(z.number().nullable()),
  centroidCents: z.array(z.number()),
  onsetsSec: z.array(z.number()),
});

const LooseNodeSchema = z.looseObject({ id: z.string().min(1), type: z.enum(NODE_TYPES) });

export const PatchInputSchema = z.object({
  version: z.literal(1).optional(),
  name: z.string().optional(),
  durationSec: z.number(),
  loop: z.boolean().optional(),
  nodes: z.array(LooseNodeSchema),
  connections: z.array(z.object({ from: z.string(), to: z.string() })),
  macros: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        value: z.number().optional(),
        targets: z.array(
          z.object({
            nodeId: z.string(),
            param: z.string(),
            min: z.number(),
            max: z.number(),
            curve: z.enum(["linear", "exp"]).optional(),
          }),
        ),
      }),
    )
    .optional(),
  bindings: z
    .array(
      z.object({
        source: z.enum(["envelope", "pitch", "centroid", "onsets"]),
        targetNodeId: z.string(),
        depth: z.number(),
      }),
    )
    .optional(),
  sketch: RuntimeSketchSchema.nullable().optional(),
});
export type PatchInput = z.infer<typeof PatchInputSchema>;

export interface NormalizeResult {
  patch: Patch | null;
  errors: string[];
  /** Values that were out of safe bounds and got clamped. */
  clamps: string[];
}

const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));

function normalizeNode(raw: Record<string, unknown>, clamps: string[]): PatchNode {
  const type = raw.type as NodeType;
  const defaults = NODE_DEFAULTS[type] as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { id: String(raw.id), type };
  for (const [key, def] of Object.entries(defaults)) {
    const v = raw[key];
    if (Array.isArray(def)) {
      const arr = Array.isArray(v) ? v.filter((x) => typeof x === "number" && Number.isFinite(x)) : [];
      out[key] = arr.length ? arr.slice(0, 8) : [...def];
    } else if (typeof def === "number") {
      let num = typeof v === "number" && Number.isFinite(v) ? v : def;
      const bounds = TYPE_BOUNDS[type]?.[key] ?? COMMON_BOUNDS[key];
      if (bounds) {
        const c = clamp(num, bounds);
        if (c !== num) clamps.push(`${out.id}.${key}: ${round(num)} → ${round(c)}`);
        num = c;
      }
      if (key === "seed" || key === "grainCount") num = Math.round(num);
      out[key] = num;
    } else if (typeof def === "string") {
      const allowed = ENUMS[key];
      if (key === "targetNodeId") out[key] = typeof v === "string" ? v : def;
      else out[key] = typeof v === "string" && (!allowed || allowed.includes(v)) ? v : def;
    }
  }
  if (type === "modal_resonator") {
    const n = out as Record<string, number[]>;
    const len = n.ratios.length;
    n.ratios = n.ratios.map((r) => clamp(r, [0.1, 40]));
    n.decays = pad(n.decays.map((d) => clamp(d, [0.01, 6])), len, 0.3);
    n.amplitudes = pad(n.amplitudes.map((a) => clamp(a, [0, 1])), len, 0.3);
  }
  return out as unknown as PatchNode;
}

function pad(arr: number[], len: number, fill: number): number[] {
  const out = arr.slice(0, len);
  while (out.length < len) out.push(fill);
  return out;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Parse any JSON-ish patch (LLM output, URL hash, preset) into a safe, fully-specified Patch. */
/**
 * Where a knob sits for the authored design: the inverse of its first target's mapping at that
 * node's current value. Without this a knob's default (often a guessed 0.5) would overwrite the
 * designed parameter the moment the patch is played. Null when the value lies outside the range.
 */
function designedPosition(
  m: { targets: { nodeId: string; param: string; min: number; max: number; curve?: "linear" | "exp" }[] },
  nodes: { id: string }[],
): number | null {
  const t = m.targets[0];
  if (!t || t.min === t.max) return null;
  const node = nodes.find((n) => n.id === t.nodeId) as Record<string, unknown> | undefined;
  const v = node?.[t.param];
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const x =
    (t.curve ?? "linear") === "exp" && t.min > 0 && t.max > 0 && v > 0
      ? Math.log(v / t.min) / Math.log(t.max / t.min)
      : (v - t.min) / (t.max - t.min);
  if (!Number.isFinite(x) || x < -1e-6 || x > 1 + 1e-6) return null;
  return Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000;
}

export function normalizePatch(input: unknown): NormalizeResult {
  const parsed = PatchInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      patch: null,
      errors: parsed.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "patch"}: ${i.message}`),
      clamps: [],
    };
  }
  const p = parsed.data;
  const clamps: string[] = [];
  const nodes = p.nodes.map((n) => normalizeNode(n as Record<string, unknown>, clamps));
  const dur = clamp(p.durationSec, [LIMITS.minDurationSec, LIMITS.maxDurationSec]);
  if (dur !== p.durationSec) clamps.push(`durationSec: ${round(p.durationSec)} → ${dur}`);
  const macros: Macro[] = (p.macros ?? []).slice(0, 8).map((m) => ({
    id: m.id,
    label: m.label,
    value: designedPosition(m, nodes) ?? clamp(m.value ?? 0.5, [0, 1]),
    targets: m.targets.slice(0, 4).map((t) => ({
      nodeId: t.nodeId,
      param: t.param,
      min: t.min,
      max: t.max,
      curve: t.curve ?? "linear",
    })),
  }));
  const bindings: ContourBinding[] = (p.bindings ?? []).map((b) => ({
    source: b.source,
    targetNodeId: b.targetNodeId,
    depth: clamp(b.depth, [0, 1]),
  }));
  const sketch: RuntimeSketch | null = p.sketch ?? null;
  return {
    patch: {
      version: 1,
      name: p.name ?? "Untitled patch",
      durationSec: dur,
      loop: p.loop ?? false,
      nodes,
      connections: p.connections,
      macros,
      bindings,
      sketch,
    },
    errors: [],
    clamps,
  };
}

/** Numeric parameter names a macro may target for a given node type. */
export function numericParams(type: NodeType): string[] {
  return Object.entries(NODE_DEFAULTS[type])
    .filter(([, v]) => typeof v === "number")
    .map(([k]) => k);
}
