/** Downsample with a simple one-pole low-pass + linear interpolation. */
export function resample(x: Float32Array, fromSr: number, toSr: number): Float32Array {
  if (fromSr === toSr) return x;
  const ratio = fromSr / toSr;
  const filtered = new Float32Array(x.length);
  if (toSr < fromSr) {
    const fc = toSr * 0.45;
    const a = Math.exp((-2 * Math.PI * fc) / fromSr);
    let y1 = 0;
    let y2 = 0;
    // two cascaded one-pole stages for a steeper roll-off
    for (let i = 0; i < x.length; i++) {
      y1 = (1 - a) * x[i] + a * y1;
      y2 = (1 - a) * y1 + a * y2;
      filtered[i] = y2;
    }
  } else filtered.set(x);
  const outLen = Math.max(1, Math.floor(x.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(filtered.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = filtered[i0] * (1 - frac) + filtered[i1] * frac;
  }
  return out;
}

export interface PitchTrack {
  hopSec: number;
  f0: (number | null)[];
  confidence: number[];
}

/**
 * YIN pitch tracker (de Cheveigné & Kawahara, 2002) on a 16 kHz copy of the input.
 * Returns one estimate per `hopSec` frame; `null` where the frame is unvoiced or too quiet.
 */
export function yinTrack(
  input: Float32Array,
  sr: number,
  opts: { hopSec?: number; minHz?: number; maxHz?: number; threshold?: number; floorDb?: number } = {},
): PitchTrack {
  const hopSec = opts.hopSec ?? 0.01;
  const minHz = opts.minHz ?? 60;
  const maxHz = opts.maxHz ?? 1500;
  const threshold = opts.threshold ?? 0.15;
  const workSr = 16000;
  const x = resample(input, sr, workSr);
  const hop = Math.round(workSr * hopSec);
  const tauMax = Math.min(Math.floor(workSr / minHz), 1024);
  const tauMin = Math.max(2, Math.floor(workSr / maxHz));
  const w = tauMax;
  const frames = Math.ceil(input.length / sr / hopSec);
  const f0: (number | null)[] = new Array(frames).fill(null);
  const confidence: number[] = new Array(frames).fill(0);

  // energy floor relative to the loudest frame
  const energies: number[] = [];
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    let s = 0;
    for (let i = start; i < Math.min(x.length, start + w); i++) s += x[i] * x[i];
    energies.push(s / w);
  }
  const maxE = Math.max(1e-12, ...energies);
  const floor = maxE * Math.pow(10, (opts.floorDb ?? -45) / 10);

  const d = new Float64Array(tauMax + 1);
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    if (start + w + tauMax >= x.length || energies[f] < floor) continue;
    d[0] = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      let s = 0;
      for (let i = 0; i < w; i++) {
        const diff = x[start + i] - x[start + i + tau];
        s += diff * diff;
      }
      d[tau] = s;
    }
    // cumulative mean normalized difference
    let running = 0;
    const cm = new Float64Array(tauMax + 1);
    cm[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      running += d[tau];
      cm[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cm[tau] < threshold) {
        while (tau + 1 <= tauMax && cm[tau + 1] < cm[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let minV = Infinity;
      for (let tau = tauMin; tau <= tauMax; tau++) minV = Math.min(minV, cm[tau]);
      confidence[f] = Math.max(0, 1 - minV);
      continue;
    }
    // parabolic interpolation
    let tauEst = best;
    if (best > 1 && best < tauMax) {
      const a = cm[best - 1];
      const b = cm[best];
      const c = cm[best + 1];
      const denom = a + c - 2 * b;
      if (Math.abs(denom) > 1e-12) tauEst = best + (a - c) / (2 * denom);
    }
    f0[f] = workSr / tauEst;
    confidence[f] = Math.max(0, 1 - cm[best]);
  }
  return { hopSec, f0, confidence };
}

/** Median filter that also folds isolated octave jumps back into line. */
export function smoothPitch(f0: (number | null)[], radius = 2): (number | null)[] {
  const cents = f0.map((f) => (f && f > 0 ? 1200 * Math.log2(f) : null));
  const out: (number | null)[] = new Array(f0.length).fill(null);
  for (let i = 0; i < cents.length; i++) {
    const c = cents[i];
    if (c === null) continue;
    const win: number[] = [];
    for (let j = Math.max(0, i - radius); j <= Math.min(cents.length - 1, i + radius); j++) {
      const v = cents[j];
      if (v !== null) win.push(v);
    }
    win.sort((a, b) => a - b);
    const med = win[Math.floor(win.length / 2)];
    let v = c;
    while (v - med > 700) v -= 1200;
    while (med - v > 700) v += 1200;
    out[i] = Math.pow(2, v / 1200);
  }
  return out;
}
