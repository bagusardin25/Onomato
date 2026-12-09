/*
 * Onomato DSP runtime.
 *
 * This file is deliberately self-contained (no imports). The build script
 * `scripts/build-runtime.mjs` strips its types into `public/onomato-runtime.mjs`,
 * and the code exporter embeds that exact file in every exported snippet, so
 * the exported synthesizer is the same code the app renders and verifies.
 */

export type Waveform = "sine" | "triangle" | "sawtooth" | "square";
export type NoiseColor = "white" | "pink" | "brown" | "crackle";
export type FilterType =
  | "lowpass"
  | "highpass"
  | "bandpass"
  | "notch"
  | "peaking"
  | "lowshelf"
  | "highshelf";
export type ShaperCurve = "soft_clip" | "hard_clip" | "fold" | "bitcrush";
export type DensityCurve = "flat" | "front" | "decay" | "onsets";

export interface OscillatorSpec {
  id: string;
  type: "oscillator";
  waveform: Waveform;
  freqStart: number;
  freqEnd: number;
  pitchCurve: "exp" | "linear";
  pitchRampSec: number;
  detune: number;
  startSec: number;
  durationSec: number;
  level: number;
}
export interface NoiseSpec {
  id: string;
  type: "noise";
  color: NoiseColor;
  seed: number;
  density: number;
  startSec: number;
  durationSec: number;
  level: number;
}
export interface FmSpec {
  id: string;
  type: "fm_operator";
  carrierFreq: number;
  carrierEndFreq: number;
  modRatio: number;
  modIndex: number;
  modDecaySec: number;
  startSec: number;
  durationSec: number;
  level: number;
}
export interface ModalSpec {
  id: string;
  type: "modal_resonator";
  baseFreq: number;
  ratios: number[];
  decays: number[];
  amplitudes: number[];
  strikeLevel: number;
  strikeMs: number;
  startSec: number;
  level: number;
}
export interface SubImpactSpec {
  id: string;
  type: "sub_impact";
  startFreq: number;
  endFreq: number;
  dropSec: number;
  durationSec: number;
  startSec: number;
  level: number;
}
export interface GranularSpec {
  id: string;
  type: "granular_burst";
  grainCount: number;
  spreadSec: number;
  grainDurationSec: number;
  sourceType: "noise" | "sine";
  freqMin: number;
  freqMax: number;
  densityCurve: DensityCurve;
  seed: number;
  startSec: number;
  level: number;
}
export interface FilterSpec {
  id: string;
  type: "biquad_filter";
  filterType: FilterType;
  freqStart: number;
  freqEnd: number;
  sweepSec: number;
  q: number;
  filterGainDb: number;
}
export interface EnvelopeSpec {
  id: string;
  type: "gain_envelope";
  delaySec: number;
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number;
  sustainSec: number;
  releaseSec: number;
  peakGain: number;
}
export interface ShaperSpec {
  id: string;
  type: "waveshaper";
  curve: ShaperCurve;
  drive: number;
  mix: number;
}
export interface DelaySpec {
  id: string;
  type: "delay";
  delaySec: number;
  feedback: number;
  dampingHz: number;
  wetMix: number;
}
export interface ReverbSpec {
  id: string;
  type: "reverb";
  decaySec: number;
  dampingHz: number;
  preDelaySec: number;
  wetMix: number;
  seed: number;
}
export interface LfoSpec {
  id: string;
  type: "lfo";
  rateHz: number;
  depth: number;
  waveform: Waveform;
  targetNodeId: string;
  targetParam: "frequency" | "gain" | "detune";
}
export interface PannerSpec {
  id: string;
  type: "panner";
  pan: number;
}

export type PatchNode =
  | OscillatorSpec
  | NoiseSpec
  | FmSpec
  | ModalSpec
  | SubImpactSpec
  | GranularSpec
  | FilterSpec
  | EnvelopeSpec
  | ShaperSpec
  | DelaySpec
  | ReverbSpec
  | LfoSpec
  | PannerSpec;

export type NodeType = PatchNode["type"];

export interface Connection {
  from: string;
  to: string;
}

export interface MacroTarget {
  nodeId: string;
  param: string;
  min: number;
  max: number;
  curve: "linear" | "exp";
}

export interface Macro {
  id: string;
  label: string;
  value: number;
  targets: MacroTarget[];
}

export type ContourSource = "envelope" | "pitch" | "centroid" | "onsets";

export interface ContourBinding {
  source: ContourSource;
  targetNodeId: string;
  depth: number;
}

/** Contours in the form the runtime consumes (derived from VocalSketchV1). */
export interface RuntimeSketch {
  hopSec: number;
  durationSec: number;
  /** Linear amplitude envelope, normalized to a 0..1 peak. */
  envelope: number[];
  /** Pitch in cents relative to the median voiced pitch; null when unvoiced. */
  pitchCents: (number | null)[];
  /** Spectral centroid in cents relative to its median. */
  centroidCents: number[];
  onsetsSec: number[];
}

export interface Patch {
  version: 1;
  name: string;
  durationSec: number;
  loop: boolean;
  nodes: PatchNode[];
  connections: Connection[];
  macros: Macro[];
  bindings: ContourBinding[];
  sketch: RuntimeSketch | null;
}

export interface BuildOptions {
  /** Context time at which patch time 0 starts. */
  startAt?: number;
  /** 0..1 multiplier applied to every contour binding depth. */
  voiceFollow?: number;
  /** Where the patch's master output connects. Defaults to ctx.destination. */
  destination?: AudioNode;
}

export interface BuildResult {
  endTime: number;
  sourceCount: number;
}

export const SOURCE_TYPES: NodeType[] = [
  "oscillator",
  "noise",
  "fm_operator",
  "modal_resonator",
  "sub_impact",
  "granular_burst",
];

/** Deterministic PRNG (Mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic noise buffer contents. */
export function noiseSamples(
  color: NoiseColor,
  length: number,
  sampleRate: number,
  seed: number,
  density: number,
): Float32Array {
  const rand = mulberry32(seed);
  const out = new Float32Array(Math.max(1, length));
  if (color === "white") {
    for (let i = 0; i < out.length; i++) out[i] = rand() * 2 - 1;
  } else if (color === "pink") {
    // Paul Kellet's refined pink noise filter.
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < out.length; i++) {
      const w = rand() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  } else if (color === "brown") {
    let last = 0;
    for (let i = 0; i < out.length; i++) {
      const w = rand() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      out[i] = last * 3.5;
    }
  } else {
    // Crackle: sparse random micro-bursts that decay in ~1 ms.
    const p = Math.min(1, Math.max(1, density) / sampleRate);
    const decay = Math.exp(-1 / (0.0012 * sampleRate));
    let env = 0;
    for (let i = 0; i < out.length; i++) {
      if (rand() < p) env = 0.35 + 0.65 * rand();
      out[i] = env * (rand() * 2 - 1);
      env *= decay;
    }
  }
  return out;
}

/** Procedural stereo reverb impulse response: decaying, progressively darker noise. */
export function reverbImpulse(
  sampleRate: number,
  decaySec: number,
  dampingHz: number,
  preDelaySec: number,
  seed: number,
): Float32Array[] {
  const pre = Math.floor(sampleRate * Math.max(0, preDelaySec));
  const length = Math.max(pre + 2, Math.floor(sampleRate * (preDelaySec + decaySec)));
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < 2; ch++) {
    const rand = mulberry32(seed + ch * 7919);
    const out = new Float32Array(length);
    let lp = 0;
    for (let i = pre; i < length; i++) {
      const t = (i - pre) / sampleRate;
      const env = Math.exp((-6.907755 * t) / Math.max(0.05, decaySec));
      const fc = Math.max(200, dampingHz * Math.exp(-t / Math.max(0.05, decaySec)));
      const a = Math.exp((-2 * Math.PI * fc) / sampleRate);
      lp = (1 - a) * (rand() * 2 - 1) + a * lp;
      out[i] = lp * env;
    }
    channels.push(out);
  }
  return channels;
}

/** Waveshaper transfer curve. */
export function shaperCurve(kind: ShaperCurve, drive: number, size = 2048): Float32Array {
  const curve = new Float32Array(size);
  const d = Math.max(1, drive);
  const bits = Math.max(2, Math.round(8 - ((d - 1) / 49) * 6));
  const levels = Math.pow(2, bits - 1);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    let y: number;
    if (kind === "soft_clip") y = Math.tanh(d * x) / Math.tanh(d);
    else if (kind === "hard_clip") y = Math.max(-1, Math.min(1, d * x));
    else if (kind === "fold") y = Math.sin((d * x * Math.PI) / 2);
    else y = Math.round(x * levels) / levels;
    curve[i] = y;
  }
  return curve;
}

/** Map a 0..1 macro position onto a parameter range. */
export function macroValue(t: MacroTarget, position: number): number {
  const x = Math.max(0, Math.min(1, position));
  if (t.curve === "exp" && t.min > 0 && t.max > 0) {
    return t.min * Math.pow(t.max / t.min, x);
  }
  return t.min + (t.max - t.min) * x;
}

/**
 * Return a copy of the patch with macro positions applied to node parameters.
 * A macro left at its default position changes nothing, so what plays (and what the gates
 * verify) is exactly the authored design; moving a knob takes over all of its targets.
 */
export function applyMacros(patch: Patch, positions?: Record<string, number>): Patch {
  const nodes = patch.nodes.map((n) => ({ ...n })) as PatchNode[];
  const byId: Record<string, Record<string, unknown>> = {};
  for (const n of nodes) byId[n.id] = n as unknown as Record<string, unknown>;
  const macros = patch.macros.map((m) => {
    const value =
      positions && typeof positions[m.id] === "number" ? positions[m.id] : m.value;
    if (Math.abs(value - m.value) < 1e-6) return { ...m, value };
    for (const t of m.targets) {
      const node = byId[t.nodeId];
      if (node && typeof node[t.param] === "number") node[t.param] = macroValue(t, value);
    }
    return { ...m, value };
  });
  return { ...patch, nodes, macros };
}

/** Return a copy with bounded humanize jitter (pitch, cutoff, timing, seeds). */
export function applyVariation(patch: Patch, seed: number, amount = 1): Patch {
  if (!seed || amount <= 0) return patch;
  const rand = mulberry32(seed);
  const j = (pct: number) => 1 + (rand() * 2 - 1) * pct * amount;
  const nodes = patch.nodes.map((src) => {
    const n = { ...src } as PatchNode;
    switch (n.type) {
      case "oscillator": {
        const k = j(0.045);
        n.freqStart *= k;
        n.freqEnd *= k;
        break;
      }
      case "fm_operator": {
        const k = j(0.04);
        n.carrierFreq *= k;
        n.carrierEndFreq *= k;
        break;
      }
      case "modal_resonator":
        n.baseFreq *= j(0.035);
        break;
      case "sub_impact": {
        const k = j(0.05);
        n.startFreq *= k;
        n.endFreq *= k;
        break;
      }
      case "biquad_filter": {
        const k = j(0.05);
        n.freqStart *= k;
        n.freqEnd *= k;
        break;
      }
      case "noise":
      case "granular_burst":
        n.seed = (n.seed + Math.floor(rand() * 100000)) >>> 0;
        break;
      case "reverb":
        n.seed = (n.seed + Math.floor(rand() * 100000)) >>> 0;
        break;
      default:
        break;
    }
    if ("startSec" in n && n.startSec > 0.005) {
      n.startSec = Math.max(0, n.startSec + (rand() * 2 - 1) * 0.01 * amount);
    }
    return n;
  });
  return { ...patch, nodes };
}

interface Endpoint {
  input: AudioNode | null;
  output: AudioNode | null;
  frequency: AudioParam[];
  gain: AudioParam[];
  detune: AudioParam[];
}

/**
 * Build the patch as a Web Audio graph inside `ctx` (live or offline).
 * The caller decides where `destination` goes (a limiter for live playback,
 * the raw OfflineAudioContext destination for verification).
 */
export function buildGraph(
  ctx: BaseAudioContext,
  patch: Patch,
  opts: BuildOptions = {},
): BuildResult {
  const t0 = opts.startAt ?? 0;
  const follow = Math.max(0, Math.min(1, opts.voiceFollow ?? 1));
  const sr = ctx.sampleRate;
  const end = t0 + patch.durationSec;
  const sketch = patch.sketch;
  let sourceCount = 0;

  const clampF = (f: number) => Math.max(20, Math.min(20000, f || 20));
  const bindingsFor = (id: string, source: ContourSource) =>
    patch.bindings.filter((b) => b.targetNodeId === id && b.source === source && b.depth > 0);

  const onsetTimes = (id: string, startSec: number): number[] => {
    if (sketch && bindingsFor(id, "onsets").length && sketch.onsetsSec.length) {
      return sketch.onsetsSec.map((o) => t0 + startSec + o);
    }
    return [t0 + startSec];
  };

  // Detune curve built from a contour, applied to a set of AudioParams.
  const applyDetuneCurve = (params: AudioParam[], cents: number[], base: number) => {
    if (!sketch || cents.length < 2 || !params.length) return;
    const curve = new Float32Array(cents.length);
    for (let i = 0; i < cents.length; i++) curve[i] = base + cents[i];
    for (const p of params) {
      try {
        p.setValueCurveAtTime(curve, t0, Math.max(0.02, sketch.durationSec));
      } catch {
        /* overlapping automation is skipped rather than crashing playback */
      }
    }
  };

  const pitchCurve = (depth: number): number[] => {
    if (!sketch) return [];
    let last = 0;
    return sketch.pitchCents.map((c) => {
      if (c !== null && Number.isFinite(c)) last = c;
      return last * depth * follow;
    });
  };
  const centroidCurve = (depth: number): number[] =>
    sketch ? sketch.centroidCents.map((c) => (Number.isFinite(c) ? c : 0) * depth * follow) : [];

  const declick = (g: GainNode, level: number, ts: number, te: number) => {
    const ramp = Math.min(0.003, (te - ts) / 3);
    g.gain.setValueAtTime(0, ts);
    g.gain.linearRampToValueAtTime(level, ts + ramp);
    g.gain.setValueAtTime(level, Math.max(ts + ramp, te - ramp));
    g.gain.linearRampToValueAtTime(0, te);
  };

  const rampParam = (
    p: AudioParam,
    from: number,
    to: number,
    ts: number,
    dur: number,
    curve: "exp" | "linear",
  ) => {
    p.setValueAtTime(from, ts);
    if (Math.abs(to - from) > 1e-6 && dur > 0.0005) {
      if (curve === "exp" && from > 0 && to > 0) p.exponentialRampToValueAtTime(to, ts + dur);
      else p.linearRampToValueAtTime(to, ts + dur);
    }
  };

  const endpoints: Record<string, Endpoint> = {};
  const noiseCache: Record<string, AudioBuffer> = {};
  const noiseBuffer = (color: NoiseColor, seconds: number, seed: number, density: number) => {
    const key = color + ":" + seed + ":" + density + ":" + seconds.toFixed(3);
    if (!noiseCache[key]) {
      const len = Math.max(1, Math.floor(seconds * sr));
      const buf = ctx.createBuffer(1, len, sr);
      buf.getChannelData(0).set(noiseSamples(color, len, sr, seed, density));
      noiseCache[key] = buf;
    }
    return noiseCache[key];
  };

  for (const node of patch.nodes) {
    const ep: Endpoint = { input: null, output: null, frequency: [], gain: [], detune: [] };
    switch (node.type) {
      case "oscillator": {
        const ts = t0 + node.startSec;
        const te = Math.min(end, ts + node.durationSec);
        if (te <= ts) break;
        const osc = ctx.createOscillator();
        osc.type = node.waveform;
        rampParam(
          osc.frequency,
          clampF(node.freqStart),
          clampF(node.freqEnd),
          ts,
          Math.min(node.pitchRampSec, te - ts),
          node.pitchCurve,
        );
        const level = ctx.createGain();
        declick(level, node.level, ts, te);
        osc.connect(level);
        const pitch = bindingsFor(node.id, "pitch");
        if (pitch.length) applyDetuneCurve([osc.detune], pitchCurve(pitch[0].depth), node.detune);
        else osc.detune.value = node.detune;
        osc.start(ts);
        osc.stop(te);
        sourceCount++;
        ep.output = level;
        ep.frequency.push(osc.frequency);
        ep.gain.push(level.gain);
        ep.detune.push(osc.detune);
        break;
      }
      case "noise": {
        const ts = t0 + node.startSec;
        const te = Math.min(end, ts + node.durationSec);
        if (te <= ts) break;
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer(node.color, te - ts, node.seed, node.density);
        const level = ctx.createGain();
        declick(level, node.level, ts, te);
        src.connect(level);
        src.start(ts);
        src.stop(te);
        sourceCount++;
        ep.output = level;
        ep.gain.push(level.gain);
        ep.detune.push(src.detune);
        break;
      }
      case "fm_operator": {
        const ts = t0 + node.startSec;
        const te = Math.min(end, ts + node.durationSec);
        if (te <= ts) break;
        const dur = te - ts;
        const carrier = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modGain = ctx.createGain();
        const cStart = clampF(node.carrierFreq);
        const cEnd = clampF(node.carrierEndFreq);
        rampParam(carrier.frequency, cStart, cEnd, ts, dur, "exp");
        rampParam(mod.frequency, clampF(cStart * node.modRatio), clampF(cEnd * node.modRatio), ts, dur, "exp");
        const dev = Math.max(0.0001, node.modIndex * cStart * node.modRatio);
        modGain.gain.setValueAtTime(dev, ts);
        modGain.gain.exponentialRampToValueAtTime(
          Math.max(0.0001, dev * 0.01),
          ts + Math.max(0.005, Math.min(node.modDecaySec, dur)),
        );
        mod.connect(modGain);
        modGain.connect(carrier.frequency);
        const level = ctx.createGain();
        declick(level, node.level, ts, te);
        carrier.connect(level);
        const pitch = bindingsFor(node.id, "pitch");
        if (pitch.length) applyDetuneCurve([carrier.detune, mod.detune], pitchCurve(pitch[0].depth), 0);
        carrier.start(ts);
        mod.start(ts);
        carrier.stop(te);
        mod.stop(te);
        sourceCount += 2;
        ep.output = level;
        ep.frequency.push(carrier.frequency);
        ep.gain.push(level.gain);
        ep.detune.push(carrier.detune, mod.detune);
        break;
      }
      case "modal_resonator": {
        const out = ctx.createGain();
        out.gain.value = node.level;
        const pitch = bindingsFor(node.id, "pitch");
        const modeCount = Math.min(node.ratios.length, 8);
        for (const ts of onsetTimes(node.id, node.startSec)) {
          if (ts >= end) continue;
          for (let i = 0; i < modeCount; i++) {
            const f = clampF(node.baseFreq * node.ratios[i]);
            if (f >= sr / 2 - 100) continue;
            const amp = Math.max(0, node.amplitudes[i] ?? 0.5);
            const decay = Math.max(0.01, node.decays[i] ?? 0.5);
            const te = Math.min(end, ts + decay * 1.15);
            const osc = ctx.createOscillator();
            osc.frequency.value = f;
            const g = ctx.createGain();
            g.gain.setValueAtTime(0, ts);
            g.gain.linearRampToValueAtTime(amp, ts + 0.0015);
            g.gain.exponentialRampToValueAtTime(Math.max(0.0001, amp * 0.001), ts + decay);
            g.gain.linearRampToValueAtTime(0, te);
            osc.connect(g);
            g.connect(out);
            if (pitch.length) applyDetuneCurve([osc.detune], pitchCurve(pitch[0].depth), 0);
            osc.start(ts);
            osc.stop(te);
            sourceCount++;
            ep.detune.push(osc.detune);
          }
          if (node.strikeLevel > 0) {
            const strikeDur = Math.max(0.002, node.strikeMs / 1000);
            const src = ctx.createBufferSource();
            src.buffer = noiseBuffer("white", strikeDur, 101, 0);
            const hp = ctx.createBiquadFilter();
            hp.type = "highpass";
            hp.frequency.value = clampF(node.baseFreq);
            const g = ctx.createGain();
            g.gain.setValueAtTime(node.strikeLevel, ts);
            g.gain.exponentialRampToValueAtTime(0.0001, ts + strikeDur);
            src.connect(hp);
            hp.connect(g);
            g.connect(out);
            src.start(ts);
            src.stop(Math.min(end, ts + strikeDur + 0.001));
            sourceCount++;
          }
        }
        ep.output = out;
        ep.gain.push(out.gain);
        break;
      }
      case "sub_impact": {
        const out = ctx.createGain();
        out.gain.value = node.level;
        const pitch = bindingsFor(node.id, "pitch");
        for (const ts of onsetTimes(node.id, node.startSec)) {
          const te = Math.min(end, ts + node.durationSec);
          if (te <= ts + 0.005) continue;
          const osc = ctx.createOscillator();
          rampParam(
            osc.frequency,
            clampF(node.startFreq),
            clampF(node.endFreq),
            ts,
            Math.min(node.dropSec, te - ts),
            "exp",
          );
          const g = ctx.createGain();
          g.gain.setValueAtTime(0, ts);
          g.gain.linearRampToValueAtTime(1, ts + 0.002);
          g.gain.exponentialRampToValueAtTime(0.001, te - 0.001);
          g.gain.linearRampToValueAtTime(0, te);
          osc.connect(g);
          g.connect(out);
          if (pitch.length) applyDetuneCurve([osc.detune], pitchCurve(pitch[0].depth), 0);
          osc.start(ts);
          osc.stop(te);
          sourceCount++;
          ep.frequency.push(osc.frequency);
          ep.detune.push(osc.detune);
        }
        ep.output = out;
        ep.gain.push(out.gain);
        break;
      }
      case "granular_burst": {
        const out = ctx.createGain();
        out.gain.value = node.level;
        const rand = mulberry32(node.seed);
        const count = Math.max(1, Math.min(300, Math.round(node.grainCount)));
        const gd = Math.max(0.002, node.grainDurationSec);
        const fmin = clampF(Math.min(node.freqMin, node.freqMax));
        const fmax = clampF(Math.max(node.freqMin, node.freqMax));
        const wantsOnsets = node.densityCurve === "onsets" || bindingsFor(node.id, "onsets").length > 0;
        const onsets = wantsOnsets && sketch && sketch.onsetsSec.length ? sketch.onsetsSec : null;
        const noiseBuf = node.sourceType === "noise" ? noiseBuffer("white", 1, node.seed + 3, 0) : null;
        for (let k = 0; k < count; k++) {
          const u = rand();
          let offset: number;
          if (onsets) offset = onsets[Math.floor(rand() * onsets.length)] + rand() * 0.035;
          else if (node.densityCurve === "front") offset = node.spreadSec * Math.pow(u, 2.5);
          else if (node.densityCurve === "decay") offset = node.spreadSec * Math.pow(u, 1.5);
          else offset = node.spreadSec * u;
          const ts = t0 + node.startSec + offset;
          const dur = gd * (0.6 + 0.8 * rand());
          const te = Math.min(end, ts + dur);
          if (te <= ts + 0.001) continue;
          const f = fmin * Math.pow(fmax / fmin, rand());
          const amp = 0.4 + 0.6 * rand();
          const g = ctx.createGain();
          g.gain.setValueAtTime(0, ts);
          g.gain.linearRampToValueAtTime(amp, ts + Math.min(0.004, dur * 0.15));
          g.gain.exponentialRampToValueAtTime(Math.max(0.0001, amp * 0.002), te);
          if (noiseBuf) {
            const src = ctx.createBufferSource();
            src.buffer = noiseBuf;
            const bp = ctx.createBiquadFilter();
            bp.type = "bandpass";
            bp.frequency.value = f;
            bp.Q.value = 4;
            src.connect(bp);
            bp.connect(g);
            src.start(ts, rand() * 0.9);
            src.stop(te);
          } else {
            const osc = ctx.createOscillator();
            osc.frequency.value = f;
            osc.connect(g);
            osc.start(ts);
            osc.stop(te);
          }
          g.connect(out);
          sourceCount++;
        }
        ep.output = out;
        ep.gain.push(out.gain);
        break;
      }
      case "biquad_filter": {
        const f = ctx.createBiquadFilter();
        f.type = node.filterType;
        rampParam(
          f.frequency,
          clampF(node.freqStart),
          clampF(node.freqEnd),
          t0,
          Math.max(0, Math.min(node.sweepSec, patch.durationSec)),
          "exp",
        );
        f.Q.value = Math.max(0.0001, Math.min(25, node.q));
        f.gain.value = node.filterGainDb;
        const pitch = bindingsFor(node.id, "pitch");
        const centroid = bindingsFor(node.id, "centroid");
        if (centroid.length) applyDetuneCurve([f.detune], centroidCurve(centroid[0].depth), 0);
        else if (pitch.length) applyDetuneCurve([f.detune], pitchCurve(pitch[0].depth), 0);
        ep.input = f;
        ep.output = f;
        ep.frequency.push(f.frequency);
        ep.detune.push(f.detune);
        break;
      }
      case "gain_envelope": {
        const g = ctx.createGain();
        const floor = 0.0001;
        const peak = Math.max(floor, node.peakGain);
        const sus = Math.max(floor, node.sustainLevel * peak);
        let t = t0;
        g.gain.setValueAtTime(0, t);
        t += Math.max(0, node.delaySec);
        g.gain.setValueAtTime(0, t);
        t += Math.max(0.001, node.attackSec);
        g.gain.linearRampToValueAtTime(peak, t);
        t += Math.max(0, node.holdSec);
        g.gain.setValueAtTime(peak, t);
        t += Math.max(0.001, node.decaySec);
        g.gain.exponentialRampToValueAtTime(sus, t);
        t += Math.max(0, node.sustainSec);
        g.gain.setValueAtTime(sus, t);
        t += Math.max(0.001, node.releaseSec);
        g.gain.exponentialRampToValueAtTime(floor, t);
        g.gain.linearRampToValueAtTime(0, t + 0.002);
        ep.input = g;
        ep.output = g;
        ep.gain.push(g.gain);
        break;
      }
      case "waveshaper": {
        const input = ctx.createGain();
        const out = ctx.createGain();
        const shaper = ctx.createWaveShaper();
        shaper.curve = shaperCurve(node.curve, node.drive) as Float32Array<ArrayBuffer>;
        shaper.oversample = node.curve === "bitcrush" ? "none" : "2x";
        const wet = ctx.createGain();
        const dry = ctx.createGain();
        const mix = Math.max(0, Math.min(1, node.mix));
        wet.gain.value = mix;
        dry.gain.value = 1 - mix;
        input.connect(shaper);
        shaper.connect(wet);
        wet.connect(out);
        input.connect(dry);
        dry.connect(out);
        ep.input = input;
        ep.output = out;
        ep.gain.push(out.gain);
        break;
      }
      case "delay": {
        const input = ctx.createGain();
        const out = ctx.createGain();
        const d = ctx.createDelay(1);
        d.delayTime.value = Math.max(0.005, Math.min(0.8, node.delaySec));
        const damp = ctx.createBiquadFilter();
        damp.type = "lowpass";
        damp.frequency.value = clampF(node.dampingHz);
        const fb = ctx.createGain();
        fb.gain.value = Math.max(0, Math.min(0.88, node.feedback));
        const wet = ctx.createGain();
        wet.gain.value = Math.max(0, Math.min(1, node.wetMix));
        input.connect(out);
        input.connect(d);
        d.connect(damp);
        damp.connect(fb);
        fb.connect(d);
        damp.connect(wet);
        wet.connect(out);
        ep.input = input;
        ep.output = out;
        ep.gain.push(wet.gain);
        break;
      }
      case "reverb": {
        const input = ctx.createGain();
        const out = ctx.createGain();
        const conv = ctx.createConvolver();
        const ir = reverbImpulse(sr, node.decaySec, node.dampingHz, node.preDelaySec, node.seed);
        const buf = ctx.createBuffer(2, ir[0].length, sr);
        buf.getChannelData(0).set(ir[0]);
        buf.getChannelData(1).set(ir[1]);
        conv.buffer = buf;
        const wetMix = Math.max(0, Math.min(1, node.wetMix));
        const wet = ctx.createGain();
        wet.gain.value = wetMix;
        const dry = ctx.createGain();
        dry.gain.value = 1 - wetMix * 0.5;
        input.connect(dry);
        dry.connect(out);
        input.connect(conv);
        conv.connect(wet);
        wet.connect(out);
        ep.input = input;
        ep.output = out;
        ep.gain.push(wet.gain);
        break;
      }
      case "panner": {
        const p = ctx.createStereoPanner();
        p.pan.value = Math.max(-1, Math.min(1, node.pan));
        ep.input = p;
        ep.output = p;
        break;
      }
      case "lfo":
        // Wired after all endpoints exist.
        break;
    }

    // Envelope contour binding: a gain stage after the node's output.
    const envBind = bindingsFor(node.id, "envelope");
    if (sketch && envBind.length && ep.output && sketch.envelope.length >= 2) {
      const d = Math.max(0, Math.min(1, envBind[0].depth * follow));
      const curve = new Float32Array(sketch.envelope.length);
      for (let i = 0; i < curve.length; i++) curve[i] = 1 - d + d * sketch.envelope[i];
      const g = ctx.createGain();
      try {
        g.gain.setValueCurveAtTime(curve, t0, Math.max(0.02, sketch.durationSec));
        g.gain.setValueAtTime(1 - d + d * sketch.envelope[sketch.envelope.length - 1], t0 + Math.max(0.02, sketch.durationSec) + 0.001);
      } catch {
        /* ignore */
      }
      ep.output.connect(g);
      ep.output = g;
    }
    endpoints[node.id] = ep;
  }

  // LFOs modulate parameters of other nodes.
  for (const node of patch.nodes) {
    if (node.type !== "lfo") continue;
    const target = endpoints[node.targetNodeId];
    if (!target) continue;
    const params = target[node.targetParam];
    if (!params.length) continue;
    const osc = ctx.createOscillator();
    osc.type = node.waveform;
    osc.frequency.value = Math.max(0.1, Math.min(40, node.rateHz));
    const depth = ctx.createGain();
    depth.gain.value = node.depth;
    osc.connect(depth);
    for (const p of params) depth.connect(p);
    osc.start(t0);
    osc.stop(end);
    sourceCount++;
  }

  const master = ctx.createGain();
  master.connect(opts.destination ?? ctx.destination);
  for (const c of patch.connections) {
    const from = endpoints[c.from];
    if (!from || !from.output) continue;
    if (c.to === "master") {
      from.output.connect(master);
      continue;
    }
    const to = endpoints[c.to];
    if (to && to.input) from.output.connect(to.input);
  }

  return { endTime: end, sourceCount };
}

/** Render a patch offline. Returns the raw (pre-limiter) stereo PCM. */
export async function renderOffline(
  patch: Patch,
  opts: { sampleRate?: number; voiceFollow?: number } = {},
): Promise<AudioBuffer> {
  const sampleRate = opts.sampleRate ?? 44100;
  const length = Math.max(1, Math.ceil(patch.durationSec * sampleRate));
  const ctx = new OfflineAudioContext(2, length, sampleRate);
  buildGraph(ctx, patch, { startAt: 0, voiceFollow: opts.voiceFollow });
  return ctx.startRendering();
}

/** Safety output chain for speakers: soft limiter so a bad patch never hurts ears. */
export function createSafeOutput(ctx: BaseAudioContext, volume = 0.8): AudioNode {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 4;
  limiter.ratio.value = 16;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  const vol = ctx.createGain();
  vol.gain.value = volume;
  limiter.connect(vol);
  vol.connect(ctx.destination);
  return limiter;
}
