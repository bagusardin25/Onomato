import { z } from "zod";
import type { RuntimeSketch } from "@/lib/dsp/runtime";
import { detectOnsets, frameEnvelopeDb, HOP_SEC, toMono } from "@/lib/analysis/features";
import { powerSpectrum } from "@/lib/analysis/fft";
import { smoothPitch, yinTrack } from "./yin";

export const VocalSketchSchema = z.object({
  durationSec: z.number(),
  hopSec: z.number(),
  envelopeDb: z.array(z.number()),
  pitchCents: z.array(z.number().nullable()),
  pitchConfidence: z.array(z.number()),
  voicedRatio: z.number(),
  medianPitchHz: z.number().nullable(),
  centroidHz: z.array(z.number()),
  onsetsSec: z.array(z.number()),
});
export type VocalSketchV1 = z.infer<typeof VocalSketchSchema>;

export const MAX_SKETCH_SEC = 6;
export const MIN_SKETCH_SEC = 0.05;

/** Trim leading/trailing silence (relative to the loudest frame) and clamp length. */
export function trimSilence(x: Float32Array, sr: number, floorDb = -45): Float32Array {
  const env = frameEnvelopeDb(x, sr);
  const max = Math.max(...env);
  const hop = Math.round(sr * HOP_SEC);
  let first = env.findIndex((v) => v > max + floorDb);
  let last = env.length - 1;
  while (last > 0 && env[last] <= max + floorDb) last--;
  if (first < 0) return x.slice(0, 0);
  first = Math.max(0, first - 1);
  last = Math.min(env.length - 1, last + 2);
  const start = first * hop;
  const end = Math.min(x.length, (last + 1) * hop, start + Math.round(MAX_SKETCH_SEC * sr));
  return x.slice(start, end);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Deterministic contour extraction from a (trimmed) mono recording. */
export function extractSketch(input: Float32Array | Float32Array[], sr: number): VocalSketchV1 {
  const x = Array.isArray(input) ? toMono(input) : input;
  const env = frameEnvelopeDb(x, sr);
  const maxDb = Math.max(-120, ...env);
  const frames = env.length;
  const track = yinTrack(x, sr, { minHz: 70, maxHz: 1200 });
  const smoothed = smoothPitch(track.f0);
  const voicedHz = smoothed.filter((v): v is number => v !== null);
  const medianPitchHz = voicedHz.length ? median(voicedHz) : null;
  const pitchCents: (number | null)[] = [];
  const pitchConfidence: number[] = [];
  for (let f = 0; f < frames; f++) {
    const v = smoothed[f] ?? null;
    pitchCents.push(v && medianPitchHz ? Math.round(1200 * Math.log2(v / medianPitchHz)) : null);
    pitchConfidence.push(Math.round((track.confidence[f] ?? 0) * 100) / 100);
  }
  const hop = Math.round(sr * HOP_SEC);
  const centroidHz: number[] = [];
  const size = 1024;
  const binHz = sr / size;
  for (let f = 0; f < frames; f++) {
    if (env[f] < maxDb - 45) {
      centroidHz.push(0);
      continue;
    }
    const p = powerSpectrum(x, f * hop - size / 2, size);
    let num = 0;
    let den = 0;
    for (let k = 1; k < p.length; k++) {
      num += k * binHz * p[k];
      den += p[k];
    }
    centroidHz.push(den > 0 ? Math.round(num / den) : 0);
  }
  const voiced = pitchCents.filter((c) => c !== null).length;
  return {
    durationSec: x.length / sr,
    hopSec: HOP_SEC,
    envelopeDb: env.map((v) => Math.round(Math.max(v, maxDb - 80) * 10) / 10),
    pitchCents,
    pitchConfidence,
    voicedRatio: frames ? Math.round((voiced / frames) * 100) / 100 : 0,
    medianPitchHz: medianPitchHz ? Math.round(medianPitchHz * 10) / 10 : null,
    centroidHz,
    onsetsSec: detectOnsets(x, sr, { minGapSec: 0.07, floorDb: -28 }).map((t) => Math.round(t * 1000) / 1000),
  };
}

/** Convert a sketch to the compact form the DSP runtime consumes. */
export function toRuntimeSketch(s: VocalSketchV1): RuntimeSketch {
  const maxDb = Math.max(...s.envelopeDb);
  const envelope = s.envelopeDb.map((db) => {
    const v = Math.pow(10, (db - maxDb) / 20);
    return Math.round((v < 0.003 ? 0 : v) * 1000) / 1000;
  });
  const voicedCentroids = s.centroidHz.filter((c) => c > 0);
  const med = median(voicedCentroids) || 1000;
  const centroidCents = s.centroidHz.map((c) =>
    c > 0 ? Math.round(Math.max(-2400, Math.min(2400, 1200 * Math.log2(c / med)))) : 0,
  );
  return {
    hopSec: s.hopSec,
    durationSec: s.durationSec,
    envelope,
    pitchCents: s.pitchCents,
    centroidCents,
    onsetsSec: s.onsetsSec,
  };
}

function downsample<T extends number | null>(arr: T[], points: number): T[] {
  if (arr.length <= points) return arr;
  const out: T[] = [];
  for (let i = 0; i < points; i++) out.push(arr[Math.floor((i * arr.length) / points)]);
  return out;
}

/** Compact numeric summary sent to the LLM (raw audio never leaves the browser). */
export function summarizeSketch(s: VocalSketchV1, points = 64) {
  return {
    durationSec: Math.round(s.durationSec * 1000) / 1000,
    voicedRatio: s.voicedRatio,
    medianPitchHz: s.medianPitchHz,
    onsetsSec: s.onsetsSec,
    envelopeDb: downsample(s.envelopeDb, points).map((v) => Math.round(v)),
    pitchCentsRelative: downsample(s.pitchCents, points),
    centroidHz: downsample(s.centroidHz, points),
    pointsSpanSec: Math.round(s.durationSec * 1000) / 1000,
  };
}
export type SketchSummary = ReturnType<typeof summarizeSketch>;
