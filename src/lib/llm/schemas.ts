import { z } from "zod";
import { AcousticTargetSchema, NODE_TYPES, PatchInputSchema } from "@/lib/schema/patch";

/**
 * Flat superset node schema for cross-provider structured output reliability
 * (Gemini, OpenAI, DeepSeek). Normalized & clamped afterwards by `normalizePatch()`.
 */
export const LlmNodeSchema = z.object({
  id: z.string().min(1).describe("Short unique node ID (not 'master')"),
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

export const LlmPatchResponseSchema = z.object({
  patch: z.object({
    name: z.string().min(1).max(80),
    durationSec: z.number().min(0.05).max(6),
    loop: z.boolean().optional(),
    nodes: z.array(LlmNodeSchema).min(1).max(20),
    connections: z
      .array(z.object({ from: z.string().min(1), to: z.string().min(1) }))
      .min(1)
      .max(40),
    macros: z
      .array(
        z.object({
          id: z.string().min(1),
          label: z.string().min(1).max(32),
          value: z.number().min(0).max(1),
          targets: z
            .array(
              z.object({
                nodeId: z.string().min(1),
                param: z.string().min(1),
                min: z.number(),
                max: z.number(),
                curve: z.enum(["linear", "exp"]),
              }),
            )
            .min(1)
            .max(4),
        }),
      )
      .min(1)
      .max(6),
    bindings: z
      .array(
        z.object({
          source: z.enum(["envelope", "pitch", "centroid", "onsets"]),
          targetNodeId: z.string().min(1),
          depth: z.number().min(0).max(1),
        }),
      )
      .optional(),
  }),
  acousticTarget: AcousticTargetSchema,
  designNotes: z.string().min(1).max(400),
  isFundamentalLimit: z.boolean(),
  limitReason: z.string().max(240).optional(),
});
export type LlmPatchResponse = z.infer<typeof LlmPatchResponseSchema>;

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
