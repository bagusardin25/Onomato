import { describe, expect, it } from "vitest";
import {
  computeFeatures,
  detectOnsets,
  lagAlignedPearson,
  pearson,
} from "@/lib/analysis/features";
import { fft, powerSpectrum } from "@/lib/analysis/fft";

const SR = 44100;

function makeSine(freq: number, durSec: number, amp = 0.5, fadeInSec = 0.002, fadeOutSec = 0.05): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  const fi = Math.max(1, Math.round(SR * fadeInSec));
  const fo = Math.max(1, Math.round(SR * fadeOutSec));
  for (let i = 0; i < n; i++) {
    let env = 1;
    if (i < fi) env *= i / fi;
    if (i > n - fo) env *= Math.max(0, (n - i) / fo);
    out[i] = Math.sin((2 * Math.PI * freq * i) / SR) * amp * env;
  }
  return out;
}

function makeWhiteNoise(durSec: number, amp = 0.4): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  let seed = 123456;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u = (seed / 4294967296) * 2 - 1;
    const env = i > n - 2000 ? (n - i) / 2000 : 1;
    out[i] = u * amp * env;
  }
  return out;
}

describe("FFT & acoustic features", () => {
  it("rejects non-power-of-two FFT sizes", () => {
    expect(() => fft(new Float64Array(100), new Float64Array(100))).toThrow();
  });

  it("locates pure sine frequency peak and centroid accurately", () => {
    const sig = makeSine(1000, 0.5, 0.5);
    const p = powerSpectrum(sig, 4096, 2048);
    let maxBin = 0;
    for (let k = 1; k < p.length; k++) if (p[k] > p[maxBin]) maxBin = k;
    const peakHz = (maxBin * SR) / 2048;
    expect(Math.abs(peakHz - 1000)).toBeLessThan(25);

    const f = computeFeatures([sig], SR);
    expect(Math.abs(f.centroidHz - 1000)).toBeLessThan(35);
    expect(f.peakDbfs).toBeCloseTo(20 * Math.log10(0.5), 1);
    expect(f.bands.mid).toBeGreaterThan(0.95);
    expect(f.flatness).toBeLessThan(0.05);
    expect(Math.abs(f.dcOffset)).toBeLessThan(0.005);
    expect(f.tailDropDb).toBeGreaterThan(12);
  });

  it("distinguishes low, high, and broadband noise spectra", () => {
    const lowSine = computeFeatures([makeSine(120, 0.5, 0.5)], SR);
    expect(lowSine.bands.low).toBeGreaterThan(0.9);
    expect(lowSine.centroidHz).toBeLessThan(250);

    const hiSine = computeFeatures([makeSine(5000, 0.5, 0.5)], SR);
    expect(hiSine.bands.high).toBeGreaterThan(0.9);
    expect(hiSine.centroidHz).toBeGreaterThan(4500);

    const noise = computeFeatures([makeWhiteNoise(0.5, 0.4)], SR);
    expect(noise.flatness).toBeGreaterThan(0.4);
    expect(noise.zcrHz).toBeGreaterThan(10000);
  });

  it("measures transient vs swell attack times accurately", () => {
    const fast = computeFeatures([makeSine(880, 0.5, 0.5, 0.003, 0.05)], SR);
    expect(fast.attackSec).toBeLessThan(0.015);

    const slow = computeFeatures([makeSine(880, 1.0, 0.5, 0.4, 0.1)], SR);
    expect(slow.attackSec).toBeGreaterThan(0.25);
    expect(slow.attackSec).toBeLessThan(0.45);
  });

  it("detects click train onsets accurately", () => {
    const n = Math.round(SR * 1.2);
    const x = new Float32Array(n);
    const targets = [0.1, 0.45, 0.85];
    for (const t of targets) {
      const s0 = Math.round(t * SR);
      for (let i = 0; i < 600 && s0 + i < n; i++) {
        x[s0 + i] = Math.sin((2 * Math.PI * 1800 * i) / SR) * Math.exp(-i / 140) * 0.8;
      }
    }
    const found = detectOnsets(x, SR);
    expect(found.length).toBe(targets.length);
    for (let i = 0; i < targets.length; i++) {
      expect(Math.abs(found[i] - targets[i])).toBeLessThan(0.02);
    }
  });

  it("recovers correlation across small frame lags with lagAlignedPearson", () => {
    const a = Array.from({ length: 60 }, (_, i) => (i >= 10 && i <= 25 ? 1 : 0));
    // Shifted +3 frames (30 ms)
    const b = Array.from({ length: 60 }, (_, i) => (i >= 13 && i <= 28 ? 1 : 0));
    expect(pearson(a, b)).toBeLessThan(0.8);
    const aligned = lagAlignedPearson(a, b, 5);
    expect(aligned.r).toBeGreaterThan(0.99);
    expect(aligned.lagFrames).toBe(3);
  });
  it("times the attack of a sequence of hits on its first significant hit, not on the loudest later one", () => {
    const n = Math.round(SR * 0.7);
    const x = new Float32Array(n);
    for (const [t, amp] of [[0, 0.3], [0.2, 0.5], [0.4, 0.9]] as const) {
      const s0 = Math.round(t * SR);
      for (let i = 0; i < Math.round(0.08 * SR) && s0 + i < n; i++) {
        const env = Math.min(1, i / (0.002 * SR)) * Math.exp(-i / (0.02 * SR));
        x[s0 + i] += Math.sin((2 * Math.PI * 900 * i) / SR) * amp * env;
      }
    }
    const f = computeFeatures([x], SR);
    expect(f.attackSec).toBeGreaterThan(0.15);
    expect(f.firstEventAttackSec).toBeLessThan(0.01);

    // A single swell keeps its long attack under both measures.
    const swell = Float32Array.from({ length: Math.round(SR * 0.8) }, (_, i) => Math.sin((2 * Math.PI * 300 * i) / SR) * Math.min(1, i / (0.5 * SR)) * 0.5);
    const g = computeFeatures([swell], SR);
    expect(g.attackSec).toBeGreaterThan(0.3);
    expect(g.firstEventAttackSec).toBeGreaterThan(0.3);
  });
});
