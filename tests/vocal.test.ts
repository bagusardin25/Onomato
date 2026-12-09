import { describe, expect, it } from "vitest";
import { extractSketch, summarizeSketch, toRuntimeSketch, trimSilence } from "@/lib/vocal/contours";
import { resample, smoothPitch, yinTrack } from "@/lib/vocal/yin";
import { computeFeatures } from "@/lib/analysis/features";
import { gateD, hasSpatialFx, toDryPatch } from "@/lib/analysis/gates";
import { normalizePatch } from "@/lib/schema/patch";

const SR = 44100;

function makeChirp(durSec: number, fStart: number, fEnd: number): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const f = fStart * Math.pow(fEnd / fStart, u);
    phase += (2 * Math.PI * f) / SR;
    const env = Math.min(1, i / 400) * Math.min(1, (n - i) / 400);
    out[i] = (Math.sin(phase) * 0.7 + Math.sin(2 * phase) * 0.25) * env;
  }
  return out;
}

describe("Vocal contour extraction & Gate D", () => {
  it("tracks a synthetic falling chirp accurately with YIN", () => {
    const chirp = makeChirp(0.8, 440, 220);
    const track = yinTrack(chirp, SR, { minHz: 70, maxHz: 1200 });
    const smoothed = smoothPitch(track.f0);
    // Check early (~0.15s) and late (~0.65s) pitch estimates
    const early = smoothed[15];
    const late = smoothed[65];
    expect(early).not.toBeNull();
    expect(late).not.toBeNull();
    const expectedEarly = 440 * Math.pow(0.5, 0.15 / 0.8);
    const expectedLate = 440 * Math.pow(0.5, 0.65 / 0.8);
    expect(Math.abs(early! - expectedEarly) / expectedEarly).toBeLessThan(0.06);
    expect(Math.abs(late! - expectedLate) / expectedLate).toBeLessThan(0.06);
  });

  it("folds isolated octave jumps during pitch smoothing", () => {
    const raw: (number | null)[] = [200, 202, 404, 198, 201];
    const fixed = smoothPitch(raw, 2);
    expect(Math.abs(fixed[2]! - 202)).toBeLessThan(5);
  });

  it("trims leading and trailing silence cleanly", () => {
    const padded = new Float32Array(SR * 2);
    const chirp = makeChirp(0.4, 300, 300);
    padded.set(chirp, Math.round(SR * 0.8));
    const trimmed = trimSilence(padded, SR, -45);
    expect(trimmed.length / SR).toBeGreaterThan(0.38);
    expect(trimmed.length / SR).toBeLessThan(0.52);
  });

  it("extracts envelope, pitch, centroid, onsets and compact summary", () => {
    const buf = new Float32Array(Math.round(SR * 1.2));
    const c1 = makeChirp(0.28, 420, 240);
    const c2 = makeChirp(0.28, 460, 260);
    buf.set(c1, Math.round(SR * 0.08));
    buf.set(c2, Math.round(SR * 0.65));
    const sketch = extractSketch(buf, SR);
    expect(sketch.voicedRatio).toBeGreaterThan(0.35);
    expect(sketch.medianPitchHz).toBeGreaterThan(200);
    expect(sketch.onsetsSec.length).toBe(2);

    const rt = toRuntimeSketch(sketch);
    expect(rt.envelope.length).toBe(sketch.envelopeDb.length);
    const summary = summarizeSketch(sketch, 32);
    expect(summary.envelopeDb.length).toBeLessThanOrEqual(32);
    expect(resample(buf, SR, 16000).length).toBeCloseTo(16000 * 1.2, -2);
  });

  it("resample removes content above the new Nyquist instead of aliasing it (critic hears the real sound)", () => {
    const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    const tone = (f: number) => Float32Array.from({ length: SR }, (_, i) => Math.sin((2 * Math.PI * f * i) / SR) * 0.5);
    // 9 kHz would fold to 7 kHz at 16 kHz: it must be cut by > 40 dB.
    const alias = rms(resample(tone(9000), SR, 16000)) / rms(tone(9000));
    expect(20 * Math.log10(alias)).toBeLessThan(-40);
    // 1 kHz passes essentially untouched.
    const pass = rms(resample(tone(1000), SR, 16000)) / rms(tone(1000));
    expect(Math.abs(20 * Math.log10(pass))).toBeLessThan(0.2);
  });

  it("fails Gate D pitch anti-gaming check when output is unvoiced noise despite pitch binding", () => {
    const chirp = makeChirp(0.8, 440, 220);
    const rt = toRuntimeSketch(extractSketch(chirp, SR));
    const norm = normalizePatch({
      name: "Noise masquerading as pitched",
      durationSec: 0.8,
      nodes: [{ id: "n1", type: "noise", color: "white", durationSec: 0.8, level: 0.5 }],
      connections: [{ from: "n1", to: "master" }],
      bindings: [
        { source: "envelope", targetNodeId: "n1", depth: 1 },
        { source: "pitch", targetNodeId: "n1", depth: 1 },
      ],
      sketch: rt,
    });
    // Pure white noise output (untrackable pitch)
    const noise = new Float32Array(Math.round(SR * 0.8));
    let s = 7;
    for (let i = 0; i < noise.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      noise[i] = ((s / 4294967296) * 2 - 1) * 0.5;
    }
    const f = computeFeatures([noise], SR);
    const d = gateD(norm.patch!, f, [noise]);
    const pitchCheck = d.checks.find((c) => c.id === "pitch");
    expect(pitchCheck?.pass).toBe(false);
    expect(d.pass).toBe(false);
  });

  it("supports hasSpatialFx and toDryPatch without mutating the original patch", () => {
    const norm = normalizePatch({
      name: "Wet test",
      durationSec: 1,
      nodes: [
        { id: "o", type: "oscillator", durationSec: 0.5 },
        { id: "r", type: "reverb", wetMix: 0.4 },
        { id: "d", type: "delay", wetMix: 0.25 },
      ],
      connections: [
        { from: "o", to: "d" },
        { from: "d", to: "r" },
        { from: "r", to: "master" },
      ],
    });
    expect(hasSpatialFx(norm.patch!)).toBe(true);
    const dry = toDryPatch(norm.patch!);
    expect(hasSpatialFx(dry)).toBe(false);
    expect(hasSpatialFx(norm.patch!)).toBe(true);
  });
});
