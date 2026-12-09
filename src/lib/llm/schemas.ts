import { z } from "zod";
import {
  AttackClass,
  CharacterClass,
  LIMITS,
  NODE_TYPES,
  PatchInputSchema,
  SpectralClass,
  type AcousticTarget,
} from "@/lib/schema/patch";

/**
 * Flat superset node schema for cross-provider structured output reliability
 * (Gemini, OpenAI, DeepSeek). Normalized & clamped afterwards by `normalizePatch()`.
 *
 * Gemini constraint: the LLM-facing schemas below must contain NO tuples and NO
 * length/size limits (minItems/maxItems/minLength/maxLength). A tuple is rejected
 * outright, and size limits on this many optional fields exceed Gemini's
 * constrained-decoding state budget ("too many states for serving"). Limits are
 * enforced after generation instead (`finalizeLlmPatchResponse`, `normalizePatch`,
 * Gate A). `tests/llm-schema.test.ts` guards this.
 */
export const LlmNodeSchema = z.object({
  id: z.string().describe("Short unique node ID (never 'master', which is the output)"),
  type: z.enum(NODE_TYPES),
  // Source / timing common
  startSec: z.number().optional(),
  durationSec: z.number().optional(),
  level: z.number().optional(),
  seed: z.number().optional(),
  // oscillator
  waveform: z.enum(["sine", "triangle", "sawtooth", "square"]).optional(),
  freqStart: z.number().optional(),
  freqEnd: z.number().optional(),
  pitchCurve: z.enum(["exp", "linear"]).optional(),
  pitchRampSec: z.number().optional(),
  detune: z.number().optional(),
  // noise
  color: z.enum(["white", "pink", "brown", "crackle"]).optional(),
  density: z.number().optional(),
  // fm_operator
  carrierFreq: z.number().optional(),
  carrierEndFreq: z.number().optional(),
  modRatio: z.number().optional(),
  modIndex: z.number().optional(),
  modDecaySec: z.number().optional(),
  // modal_resonator
  baseFreq: z.number().optional(),
  ratios: z.array(z.number()).optional(),
  decays: z.array(z.number()).optional(),
  amplitudes: z.array(z.number()).optional(),
  strikeLevel: z.number().optional(),
  strikeMs: z.number().optional(),
  // sub_impact
  startFreq: z.number().optional(),
  endFreq: z.number().optional(),
  dropSec: z.number().optional(),
  // granular_burst
  grainCount: z.number().optional(),
  spreadSec: z.number().optional(),
  grainDurationSec: z.number().optional(),
  sourceType: z.enum(["noise", "sine"]).optional(),
  freqMin: z.number().optional(),
  freqMax: z.number().optional(),
  densityCurve: z.enum(["flat", "front", "decay", "onsets"]).optional(),
  // biquad_filter
  filterType: z
    .enum(["lowpass", "highpass", "bandpass", "notch", "peaking", "lowshelf", "highshelf"])
    .optional(),
  sweepSec: z.number().optional(),
  q: z.number().optional(),
  filterGainDb: z.number().optional(),
  // gain_envelope
  delaySec: z.number().optional(),
  attackSec: z.number().optional(),
  holdSec: z.number().optional(),
  decaySec: z.number().optional(),
  sustainLevel: z.number().optional(),
  sustainSec: z.number().optional(),
  releaseSec: z.number().optional(),
  peakGain: z.number().optional(),
  // waveshaper
  curve: z.enum(["soft_clip", "hard_clip", "fold", "bitcrush"]).optional(),
  drive: z.number().optional(),
  mix: z.number().optional(),
  // delay & reverb
  feedback: z.number().optional(),
  dampingHz: z.number().optional(),
  wetMix: z.number().optional(),
  preDelaySec: z.number().optional(),
  // lfo
  rateHz: z.number().optional(),
  depth: z.number().optional(),
  targetNodeId: z.string().optional(),
  targetParam: z.enum(["frequency", "gain", "detune"]).optional(),
  // panner
  pan: z.number().optional(),
});

/** LLM-facing acoustic target: an array instead of a tuple (Gemini rejects tuple schemas). */
export const LlmAcousticTargetSchema = z.object({
  durationRangeSec: z
    .array(z.number())
    .describe("Exactly two numbers: [minimum, maximum] expected active duration in seconds"),
  attackClass: AttackClass,
  spectralClass: SpectralClass,
  characterClass: CharacterClass,
});
export type LlmAcousticTarget = z.infer<typeof LlmAcousticTargetSchema>;

/** Coerce the LLM's duration array into a sorted, clamped [min, max] tuple. */
export function toAcousticTarget(t: LlmAcousticTarget): AcousticTarget {
  const nums = t.durationRangeSec.filter((n) => Number.isFinite(n));
  let lo = nums[0] ?? 0.2;
  let hi = nums[1] ?? nums[0] ?? 2;
  if (lo > hi) [lo, hi] = [hi, lo];
  lo = Math.min(LIMITS.maxDurationSec, Math.max(LIMITS.minDurationSec, lo));
  hi = Math.min(LIMITS.maxDurationSec, Math.max(lo, hi));
  return {
    durationRangeSec: [lo, hi],
    attackClass: t.attackClass,
    spectralClass: t.spectralClass,
    characterClass: t.characterClass,
  };
}

export const LlmPatchResponseSchema = z.object({
  patch: z.object({
    name: z.string().describe("Short patch name, at most 80 characters"),
    durationSec: z.number().describe("Total length in seconds, 0.05–6"),
    loop: z.boolean().optional(),
    nodes: z.array(LlmNodeSchema).describe("1–20 nodes"),
    connections: z
      .array(z.object({ from: z.string(), to: z.string() }))
      .describe("Audio edges; every source must reach 'master'"),
    macros: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          value: z.number(),
          targets: z
            .array(
              z.object({
                nodeId: z.string(),
                param: z.string(),
                min: z.number(),
                max: z.number(),
                curve: z.enum(["linear", "exp"]),
              }),
            )
            .describe("1–4 targets; param must be a numeric field of that node's type"),
        }),
      )
      .describe("4–6 physical knobs; value is the default position 0–1"),
    bindings: z
      .array(
        z.object({
          source: z.enum(["envelope", "pitch", "centroid", "onsets"]),
          targetNodeId: z.string(),
          depth: z.number(),
        }),
      )
      .optional(),
  }),
  acousticTarget: LlmAcousticTargetSchema,
  designNotes: z.string().describe("At most 400 characters: which sound design choices you made and why"),
  isFundamentalLimit: z.boolean(),
  limitReason: z.string().optional(),
});
export type LlmPatchResponse = z.infer<typeof LlmPatchResponseSchema>;

export interface FinalLlmPatchResponse extends Omit<LlmPatchResponse, "acousticTarget"> {
  acousticTarget: AcousticTarget;
}

/** Apply the limits the LLM-facing schema cannot carry (see header note). */
export function finalizeLlmPatchResponse(v: LlmPatchResponse): FinalLlmPatchResponse {
  return {
    ...v,
    patch: {
      ...v.patch,
      name: v.patch.name.trim().slice(0, 80) || "Untitled patch",
      nodes: v.patch.nodes.slice(0, LIMITS.maxNodes),
      connections: v.patch.connections.slice(0, 60),
      macros: v.patch.macros.slice(0, 6).map((m) => ({
        ...m,
        label: m.label.slice(0, 32),
        targets: m.targets.slice(0, 4),
      })),
    },
    acousticTarget: toAcousticTarget(v.acousticTarget),
    designNotes: v.designNotes.trim().slice(0, 400),
    limitReason: v.limitReason?.slice(0, 240),
  };
}

export const SketchSummarySchema = z.object({
  durationSec: z.number().min(0.05).max(6.5),
  voicedRatio: z.number().min(0).max(1),
  medianPitchHz: z.number().nullable(),
  onsetsSec: z.array(z.number()).max(64),
  envelopeDb: z.array(z.number()).max(128),
  pitchCentsRelative: z.array(z.number().nullable()).max(128),
  centroidHz: z.array(z.number()).max(128),
  pointsSpanSec: z.number().optional(),
});

export const GenerateRequestSchema = z
  .object({
    prompt: z.string().max(500).default(""),
    sketchSummary: SketchSummarySchema.nullable().optional(),
    provider: z.enum(["auto", "google", "openai", "deepseek"]).default("auto"),
    /** Retrieve reference recipes for the prompt (on by default; off for ablation runs). */
    useRecipes: z.boolean().default(true),
  })
  .refine((d) => d.prompt.trim().length > 0 || Boolean(d.sketchSummary), {
    message: "Provide either a text prompt or a vocal sketch summary.",
  });

export const RepairRequestSchema = z.object({
  prompt: z.string().max(500).default(""),
  patch: PatchInputSchema,
  diagnostics: z.array(z.string().min(1).max(500)).min(1).max(20),
  iteration: z.number().int().min(1).max(3),
  sketchSummary: SketchSummarySchema.nullable().optional(),
  provider: z.enum(["auto", "google", "openai", "deepseek"]).default("auto"),
});

export const MAX_CRITIC_WAV_BYTES = 256 * 1024;

export const CriticRequestSchema = z.object({
  prompt: z.string().min(1).max(500),
  wavBase64: z.string().min(60).max(Math.ceil((MAX_CRITIC_WAV_BYTES * 4) / 3) + 64),
  provider: z.enum(["auto", "google", "openai", "deepseek"]).default("auto"),
});

export const BlindListenSchema = z.object({
  soundsLike: z.string().min(1).max(200),
  characterTags: z.array(z.string().min(1).max(32)).min(1).max(8),
  confidence: z.number().min(0).max(1),
});
export type BlindListenOutput = z.infer<typeof BlindListenSchema>;

export const CriticDiagnosisSchema = z.object({
  score: z.number().int().min(1).max(10),
  blindMatch: z.boolean(),
  gapDiagnosis: z.string().min(1).max(400),
  dspFixes: z.array(z.string().min(1).max(240)).max(6),
  isFundamentalLimit: z.boolean(),
});
export type CriticDiagnosisOutput = z.infer<typeof CriticDiagnosisSchema>;
