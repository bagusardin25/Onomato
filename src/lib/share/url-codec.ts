import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import type { Patch, RuntimeSketch } from "@/lib/dsp/runtime";

export const MAX_RECOMMENDED_URL_CHARS = 4000;
export const MAX_SHARE_SKETCH_FRAMES = 128;

export interface SharedState {
  v: 1;
  prompt: string;
  patch: Patch;
  macros: Record<string, number>;
  voiceFollow: number;
}

function roundTo(n: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

function downsampleArray<T>(arr: T[], targetLen: number): T[] {
  if (arr.length <= targetLen) return arr;
  const out: T[] = new Array(targetLen);
  for (let i = 0; i < targetLen; i++) {
    out[i] = arr[Math.floor((i * arr.length) / targetLen)];
  }
  return out;
}

/** Quantize and downsample an attached vocal sketch so share URLs stay compact. */
export function compactSketchForShare(sketch: RuntimeSketch, maxFrames = MAX_SHARE_SKETCH_FRAMES): RuntimeSketch {
  const len = sketch.envelope.length;
  const targetLen = Math.min(len, maxFrames);
  const env = downsampleArray(sketch.envelope, targetLen).map((v) => roundTo(Math.max(0, Math.min(1, v)), 2));
  const pitch = downsampleArray(sketch.pitchCents, targetLen).map((v) => (v === null ? null : Math.round(v)));
  const centroid = downsampleArray(sketch.centroidCents, targetLen).map((v) => Math.round(v));
  const hopSec = targetLen > 0 && targetLen < len ? roundTo(sketch.durationSec / targetLen, 4) : roundTo(sketch.hopSec, 4);
  return {
    hopSec,
    durationSec: roundTo(sketch.durationSec, 3),
    envelope: env,
    pitchCents: pitch,
    centroidCents: centroid,
    onsetsSec: sketch.onsetsSec.map((t) => roundTo(t, 3)),
  };
}

export function compactPatchForShare(patch: Patch): Patch {
  return {
    ...patch,
    sketch: patch.sketch ? compactSketchForShare(patch.sketch) : null,
  };
}

export function encodeShare(state: SharedState): string {
  const compacted: SharedState = {
    v: 1,
    prompt: state.prompt,
    patch: compactPatchForShare(state.patch),
    macros: Object.fromEntries(Object.entries(state.macros).map(([k, v]) => [k, roundTo(v, 3)])),
    voiceFollow: roundTo(state.voiceFollow, 2),
  };
  return compressToEncodedURIComponent(JSON.stringify(compacted));
}

export function measureShareHash(state: SharedState): { hash: string; length: number; withinSoftCap: boolean } {
  const encoded = encodeShare(state);
  const hash = `#patch=${encoded}`;
  return {
    hash,
    length: hash.length,
    withinSoftCap: hash.length <= MAX_RECOMMENDED_URL_CHARS,
  };
}

export function decodeShare(hash: string): SharedState | null {
  try {
    const raw = hash.startsWith("#patch=") ? hash.slice(7) : hash.startsWith("patch=") ? hash.slice(6) : hash;
    const json = decompressFromEncodedURIComponent(raw);
    if (!json) return null;
    const data = JSON.parse(json) as SharedState;
    if (data?.v !== 1 || !data.patch) return null;
    return data;
  } catch {
    return null;
  }
}
