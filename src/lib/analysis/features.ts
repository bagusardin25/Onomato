import { powerSpectrum } from "./fft";

export interface AcousticFeatures {
  sampleRate: number;
  durationSec: number;
  peakDbfs: number;
  activeRmsDbfs: number;
  crestDb: number;
  clippedRatio: number;
  dcOffset: number;
  /** How far (dB) the last 15 ms sit below the active RMS. */
  tailDropDb: number;
  activeDurationSec: number;
  activeStartSec: number;
  attackSec: number;
  /** Rise time of the first significant event (>= half the global peak). Equals attackSec for single events;
   *  shorter when a later hit is the loudest, e.g. bubbles, footsteps, rhythmic drops. */
  firstEventAttackSec: number;
  centroidHz: number;
  bands: { low: number; mid: number; high: number };
  flatness: number;
  zcrHz: number;
  /** 10 ms frame RMS in dBFS. */
  envelopeDb: number[];
  onsetsSec: number[];
}

export const HOP_SEC = 0.01;
const SILENCE_DB = -120;

export const toDb = (x: number) => (x > 1e-12 ? 20 * Math.log10(x) : SILENCE_DB);

/** Average channels into mono. */
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const len = channels[0].length;
  const out = new Float32Array(len);
  for (const ch of channels) for (let i = 0; i < len; i++) out[i] += ch[i] / channels.length;
  return out;
}

/** Frame RMS envelope in dBFS with a 10 ms hop. */
export function frameEnvelopeDb(x: Float32Array, sr: number, hopSec = HOP_SEC): number[] {
  const hop = Math.max(1, Math.round(sr * hopSec));
  const frames = Math.ceil(x.length / hop);
  const env: number[] = new Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    const a = f * hop;
    const b = Math.min(x.length, a + hop);
    for (let i = a; i < b; i++) s += x[i] * x[i];
    env[f] = toDb(Math.sqrt(s / Math.max(1, b - a)));
  }
  return env;
}

/**
 * Spectral-flux onset detection (10 ms hop). Returns onset times in seconds.
 * Used for both rendered output (Gate D) and vocal sketches.
 */
export function detectOnsets(x: Float32Array, sr: number, opts: { minGapSec?: number; floorDb?: number } = {}): number[] {
  const hop = Math.max(1, Math.round(sr * HOP_SEC));
  const size = 1024;
  const frames = Math.ceil(x.length / hop);
  if (frames < 3) return [];
  const env = frameEnvelopeDb(x, sr);
  const maxDb = Math.max(...env);
  const floorDb = maxDb + (opts.floorDb ?? -30);
  const flux = new Float64Array(frames);
  let prev: Float64Array | null = null;
  for (let f = 0; f < frames; f++) {
    const p = powerSpectrum(x, f * hop - size / 2, size);
    const mag = new Float64Array(p.length);
    for (let k = 0; k < p.length; k++) mag[k] = Math.log1p(Math.sqrt(p[k]) * 10);
    if (prev) {
      let s = 0;
      for (let k = 0; k < mag.length; k++) {
        const d = mag[k] - prev[k];
        if (d > 0) s += d;
      }
      flux[f] = s;
    }
    prev = mag;
  }
  // Envelope rise also counts (helps with tonal onsets that have little broadband flux).
  const onsets: number[] = [];
  const minGap = Math.round((opts.minGapSec ?? 0.06) / HOP_SEC);
  const meanFlux = flux.reduce((a, b) => a + b, 0) / frames;
  let maxFlux = 0;
  for (let f = 0; f < frames; f++) if (flux[f] > maxFlux) maxFlux = flux[f];
  let last = -minGap;
  for (let f = 1; f < frames - 1; f++) {
    const lo = Math.max(0, f - 6);
    const hi = Math.min(frames, f + 7);
    const win = Array.from(flux.slice(lo, hi)).sort((a, b) => a - b);
    const median = win[Math.floor(win.length / 2)];
    const threshold = median * 1.5 + meanFlux * 0.5;
    const isPeak = flux[f] > flux[f - 1] && flux[f] >= flux[f + 1] && flux[f] > threshold;
    const envBefore = Math.min(env[Math.max(0, f - 3)], env[Math.max(0, f - 2)], env[f - 1]);
    const envAfter = Math.max(env[f], env[Math.min(frames - 1, f + 1)], env[Math.min(frames - 1, f + 2)]);
    const envRise = envAfter - envBefore;
    const loudEnough = envAfter > floorDb;
    const realAttack = envRise >= 2.5 || (flux[f] >= maxFlux * 0.45 && flux[f] > median * 3.5 + meanFlux);
    if (isPeak && loudEnough && realAttack && f - last >= minGap) {
      onsets.push(Math.max(0, (f - 0.5) * HOP_SEC));
      last = f;
    }
  }
  return onsets;
}

/**
 * Rise time of the first event that reaches half the global peak, on a 1 ms peak envelope:
 * walk back from where it crosses 50% to the valley or silence before it, walk forward to its own
 * peak, and time the rise from that start to 90% of that peak.
 */
function firstEventAttack(raw: number[], maxPk: number, blkSec: number, fallback: number): number {
  if (maxPk <= 0) return fallback;
  // A ±4 ms running max removes carrier ripple (a 1 ms block can miss a low tone's crest),
  // which would otherwise stop the backward walk early.
  const env = raw.map((_, i) => {
    let m = 0;
    for (let j = Math.max(0, i - 4); j <= Math.min(raw.length - 1, i + 4); j++) m = Math.max(m, raw[j]);
    return m;
  });
  const k = env.findIndex((v) => v >= 0.5 * maxPk);
  if (k < 0) return fallback;
  let start = k;
  while (start > 0 && env[start - 1] > 0.02 * maxPk && env[start - 1] <= env[start] * 1.1) start--;
  let peak = k;
  const limit = Math.min(env.length - 1, k + Math.round(0.3 / blkSec));
  for (let i = k + 1; i <= limit; i++) {
    if (env[i] >= env[peak]) peak = i;
    else if (env[i] < 0.5 * env[peak]) break;
  }
  let i90 = start;
  while (i90 < peak && env[i90] < 0.9 * env[peak]) i90++;
  return Math.min(fallback, (i90 - start) * blkSec);
}

export function computeFeatures(channels: Float32Array[], sr: number): AcousticFeatures {
  const x = toMono(channels);
  const n = x.length;
  let peak = 0;
  let clipped = 0;
  let sum = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
      if (a >= 0.999) clipped++;
    }
  }
  for (let i = 0; i < n; i++) sum += x[i];
  const totalSamples = channels.reduce((a, c) => a + c.length, 0);
  const env = frameEnvelopeDb(x, sr);
  const maxEnv = env.length ? Math.max(...env) : SILENCE_DB;
  const activeThreshold = maxEnv - 40;
  let first = -1;
  let last = -1;
  for (let f = 0; f < env.length; f++) {
    if (env[f] > activeThreshold && env[f] > -100) {
      if (first < 0) first = f;
      last = f;
    }
  }
  const hop = Math.round(sr * HOP_SEC);
  const aStart = first < 0 ? 0 : first * hop;
  const aEnd = last < 0 ? 0 : Math.min(n, (last + 1) * hop);

  // Active RMS
  let s2 = 0;
  for (let i = aStart; i < aEnd; i++) s2 += x[i] * x[i];
  const activeRms = Math.sqrt(s2 / Math.max(1, aEnd - aStart));

  // Tail (last 15 ms of the render)
  const tailLen = Math.max(1, Math.round(sr * 0.015));
  let t2 = 0;
  for (let i = Math.max(0, n - tailLen); i < n; i++) t2 += x[i] * x[i];
  const tailRms = Math.sqrt(t2 / tailLen);

  // Attack on a 1 ms peak envelope
  const blk = Math.max(1, Math.round(sr * 0.001));
  const peaks: number[] = [];
  for (let i = 0; i < n; i += blk) {
    let m = 0;
    for (let j = i; j < Math.min(n, i + blk); j++) m = Math.max(m, Math.abs(x[j]));
    peaks.push(m);
  }
  const maxPk = Math.max(0, ...peaks);
  let i10 = -1;
  let i90 = -1;
  for (let i = 0; i < peaks.length; i++) {
    if (i10 < 0 && peaks[i] >= 0.1 * maxPk) i10 = i;
    if (i90 < 0 && peaks[i] >= 0.9 * maxPk) {
      i90 = i;
      break;
    }
  }
  const attackSec = i10 >= 0 && i90 >= 0 ? ((i90 - i10) * blk) / sr : 0;
  const firstEventAttackSec = firstEventAttack(peaks, maxPk, (blk / sr), attackSec);

  // Spectral features over the active region
  const size = 2048;
  const sHop = 1024;
  let wSum = 0;
  let cSum = 0;
  let low = 0;
  let mid = 0;
  let high = 0;
  let flatAcc = 0;
  let flatW = 0;
  const binHz = sr / size;
  for (let start = aStart; start < Math.max(aStart + 1, aEnd); start += sHop) {
    const p = powerSpectrum(x, start, size);
    let frameE = 0;
    let logSum = 0;
    let cnt = 0;
    for (let k = 1; k < p.length; k++) {
      const f = k * binHz;
      const e = p[k];
      frameE += e;
      cSum += f * e;
      if (f < 250) low += e;
      else if (f < 2500) mid += e;
      else high += e;
      if (f >= 40 && f <= 16000) {
        logSum += Math.log(e + 1e-12);
        cnt++;
      }
    }
    wSum += frameE;
    if (frameE > 1e-9 && cnt) {
      const arith = frameE / (p.length - 1);
      const geo = Math.exp(logSum / cnt);
      flatAcc += Math.min(1, geo / (arith + 1e-12)) * frameE;
      flatW += frameE;
    }
  }
  const bandTotal = low + mid + high || 1;

  // Zero crossing rate in the active region
  let zc = 0;
  for (let i = aStart + 1; i < aEnd; i++) if ((x[i - 1] >= 0) !== (x[i] >= 0)) zc++;

  return {
    sampleRate: sr,
    durationSec: n / sr,
    peakDbfs: toDb(peak),
    activeRmsDbfs: toDb(activeRms),
    crestDb: toDb(peak) - toDb(activeRms),
    clippedRatio: clipped / Math.max(1, totalSamples),
    dcOffset: sum / Math.max(1, n),
    tailDropDb: toDb(activeRms) - toDb(tailRms),
    activeDurationSec: (aEnd - aStart) / sr,
    activeStartSec: aStart / sr,
    attackSec,
    firstEventAttackSec,
    centroidHz: wSum > 0 ? cSum / wSum : 0,
    bands: { low: low / bandTotal, mid: mid / bandTotal, high: high / bandTotal },
    flatness: flatW > 0 ? flatAcc / flatW : 0,
    zcrHz: (zc / Math.max(1, aEnd - aStart)) * sr,
    envelopeDb: env,
    onsetsSec: detectOnsets(x, sr),
  };
}

export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  if (da === 0 || db === 0) return 0;
  return num / Math.sqrt(da * db);
}

/**
 * Maximum Pearson correlation across integer frame lags in [-maxLag, +maxLag].
 * Positive `lagFrames` means `b` occurs later than `a`.
 */
export function lagAlignedPearson(a: number[], b: number[], maxLag = 5): { r: number; lagFrames: number } {
  const baseLen = Math.min(a.length, b.length);
  if (baseLen < 3) return { r: 0, lagFrames: 0 };
  const minOverlap = Math.min(5, baseLen);
  let bestR = -Infinity;
  let bestLag = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const aStart = lag < 0 ? -lag : 0;
    const bStart = lag > 0 ? lag : 0;
    const n = Math.min(a.length - aStart, b.length - bStart);
    if (n < minOverlap) continue;
    const r = pearson(a.slice(aStart, aStart + n), b.slice(bStart, bStart + n));
    if (r > bestR + 1e-9 || (Math.abs(r - bestR) <= 1e-9 && Math.abs(lag) < Math.abs(bestLag))) {
      bestR = r;
      bestLag = lag;
    }
  }
  return bestR === -Infinity ? { r: 0, lagFrames: 0 } : { r: bestR, lagFrames: bestLag };
}
