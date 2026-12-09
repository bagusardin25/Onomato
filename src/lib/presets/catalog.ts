import type { Patch, RuntimeSketch } from "@/lib/dsp/runtime";
import type {
  BlindCriticSummary,
  InjectedFaultInfo,
  RepairTraceStep,
} from "@/lib/pipeline/loop";
import type { AcousticTarget, PatchInput } from "@/lib/schema/patch";
import type { VocalSketchV1 } from "@/lib/vocal/contours";
import recordedTracesRaw from "./recorded-traces.json";
import sketchFixturesRaw from "./sketch-fixtures.json";
import { SFX_LIBRARY } from "./library";

export { SFX_LIBRARY };

export type CaseCategory = "typical" | "confusing" | "failure";
export type SketchId = "pew" | "beatbox" | "whisper";

export interface SketchFixture {
  id: SketchId;
  label: string;
  source: "synthetic-stand-in" | "recorded";
  sketch: VocalSketchV1;
  runtimeSketch: RuntimeSketch;
}

export const SKETCH_FIXTURES = sketchFixturesRaw as Record<SketchId, SketchFixture>;

export function getSketchFixture(id: SketchId): SketchFixture {
  return SKETCH_FIXTURES[id];
}

export interface RecordedTrace {
  provider: string;
  model: string;
  recordedAt: string;
  totalLatencyMs?: number;
  finalPass: boolean;
  iteration1Pass: boolean;
  repairCount: number;
  designNotes?: string;
  isFundamentalLimit?: boolean;
  limitReason?: string | null;
  injectedFault?: InjectedFaultInfo;
  patch?: Patch | PatchInput;
  declaredTarget?: AcousticTarget | null;
  iterations: RepairTraceStep[];
  critic?: BlindCriticSummary | null;
}

export const RECORDED_TRACES = recordedTracesRaw as Record<string, RecordedTrace>;

export interface LabCase {
  id: string;
  num: number;
  category: CaseCategory;
  title: string;
  prompt: string;
  /** Who designed the patch shipped with the case. */
  origin: "hand-authored" | "llm-generated";
  notes: string;
  expectation: string;
  declaredTarget?: AcousticTarget;
  sketchId?: SketchId;
  patch: PatchInput;
  trace?: RecordedTrace;
  /** Plain label used in closed-set listening tests ("coin pickup in a video game"). */
  listenLabel?: string;
  /** Words the recipe retriever matches against a prompt. */
  tags?: string[];
}

const pewPatch: PatchInput = {
  name: "Vocal Sketch Laser",
  durationSec: 1.9,
  nodes: [
    { id: "fm1", type: "fm_operator", carrierFreq: 1500, carrierEndFreq: 1400, modRatio: 1.5, modIndex: 2.2, modDecaySec: 1.6, startSec: 0, durationSec: 1.6, level: 0.34 },
    { id: "osc1", type: "oscillator", waveform: "sine", freqStart: 1960, freqEnd: 1850, pitchCurve: "exp", pitchRampSec: 1.6, startSec: 0, durationSec: 1.6, level: 0.18 },
    { id: "bus", type: "gain_envelope", attackSec: 0.002, holdSec: 1.5, decaySec: 0.05, sustainLevel: 0.5, sustainSec: 0, releaseSec: 0.04, peakGain: 1 },
    { id: "dly", type: "delay", delaySec: 0.09, feedback: 0.25, dampingHz: 3500, wetMix: 0.16 },
    { id: "rev", type: "reverb", decaySec: 0.7, dampingHz: 5000, preDelaySec: 0.015, wetMix: 0.16, seed: 21 },
  ],
  connections: [
    { from: "fm1", to: "bus" },
    { from: "osc1", to: "bus" },
    { from: "bus", to: "dly" },
    { from: "dly", to: "rev" },
    { from: "rev", to: "master" },
  ],
  macros: [
    { id: "pitch", label: "Pitch", value: 0.5, targets: [{ nodeId: "fm1", param: "carrierFreq", min: 750, max: 3000, curve: "exp" }, { nodeId: "fm1", param: "carrierEndFreq", min: 700, max: 2800, curve: "exp" }, { nodeId: "osc1", param: "freqStart", min: 980, max: 3920, curve: "exp" }, { nodeId: "osc1", param: "freqEnd", min: 925, max: 3700, curve: "exp" }] },
    { id: "buzz", label: "Buzz", value: 0.3, targets: [{ nodeId: "fm1", param: "modIndex", min: 0, max: 7, curve: "linear" }] },
    { id: "echo", label: "Echo", value: 0.3, targets: [{ nodeId: "dly", param: "wetMix", min: 0, max: 0.5, curve: "linear" }] },
    { id: "space", label: "Cave Size", value: 0.3, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.5, curve: "linear" }] },
  ],
  bindings: [
    { source: "envelope", targetNodeId: "bus", depth: 1 },
    { source: "pitch", targetNodeId: "fm1", depth: 1 },
    { source: "pitch", targetNodeId: "osc1", depth: 1 },
  ],
};

const BASE_LAB_CASES: LabCase[] = [
  {
    id: "laser-cave",
    num: 1,
    category: "typical",
    title: "Laser Ricochet in a Wet Cave",
    prompt: "Laser ricochet in a wet cave",
    listenLabel: "laser shot echoing in a cave",
    tags: ["laser", "ricochet", "cave", "echo", "sci-fi", "zap", "beam", "drip"],
    origin: "hand-authored",
    notes: "Two FM 'pew' sweeps (the shot, then a shorter, higher ricochet 0.38 s later), a pure sine sweep on top for the zap, slapback delay for the rock wall and a 1.6 s procedural cave reverb.",
    expectation: "Passes all gates: transient attack, bright centroid, tonal character.",
    patch: {
      name: "Laser Ricochet in a Wet Cave",
      durationSec: 3,
      nodes: [
        { id: "fm1", type: "fm_operator", carrierFreq: 3600, carrierEndFreq: 700, modRatio: 1.5, modIndex: 2.5, modDecaySec: 0.25, startSec: 0, durationSec: 0.34, level: 0.35 },
        { id: "osc1", type: "oscillator", waveform: "sine", freqStart: 4200, freqEnd: 1200, pitchCurve: "exp", pitchRampSec: 0.2, startSec: 0, durationSec: 0.3, level: 0.22 },
        { id: "env1", type: "gain_envelope", attackSec: 0.002, holdSec: 0.02, decaySec: 0.28, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.04, peakGain: 1 },
        { id: "fm2", type: "fm_operator", carrierFreq: 4400, carrierEndFreq: 1500, modRatio: 2.1, modIndex: 1.8, modDecaySec: 0.15, startSec: 0.38, durationSec: 0.2, level: 0.24 },
        { id: "env2", type: "gain_envelope", delaySec: 0.38, attackSec: 0.002, holdSec: 0.01, decaySec: 0.17, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.03, peakGain: 1 },
        { id: "dly", type: "delay", delaySec: 0.11, feedback: 0.35, dampingHz: 3500, wetMix: 0.32 },
        { id: "rev", type: "reverb", decaySec: 1.6, dampingHz: 4500, preDelaySec: 0.02, wetMix: 0.38, seed: 11 },
      ],
      connections: [
        { from: "fm1", to: "env1" },
        { from: "osc1", to: "env1" },
        { from: "env1", to: "dly" },
        { from: "fm2", to: "env2" },
        { from: "env2", to: "dly" },
        { from: "dly", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "pitch", label: "Pitch", value: 0.5, targets: [{ nodeId: "fm1", param: "carrierFreq", min: 1800, max: 7200, curve: "exp" }, { nodeId: "osc1", param: "freqStart", min: 2100, max: 8400, curve: "exp" }] },
        { id: "buzz", label: "Buzz", value: 0.32, targets: [{ nodeId: "fm1", param: "modIndex", min: 0, max: 8, curve: "linear" }] },
        { id: "ricochet", label: "Ricochet Echo", value: 0.5, targets: [{ nodeId: "dly", param: "feedback", min: 0, max: 0.7, curve: "linear" }] },
        { id: "cave", label: "Cave Size", value: 0.5, targets: [{ nodeId: "rev", param: "decaySec", min: 0.4, max: 2.2, curve: "exp" }] },
        { id: "wet", label: "Wetness", value: 0.47, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.8, curve: "linear" }] },
      ],
    },
  },
  {
    id: "snow-footstep",
    num: 2,
    category: "typical",
    title: "Footstep on Fresh Snow",
    prompt: "Footstep on fresh snow",
    listenLabel: "footstep on snow",
    tags: ["footstep", "step", "snow", "crunch", "walk", "boot", "foley", "gravel"],
    origin: "hand-authored",
    notes: "Snow crunch = a front-loaded burst of tiny band-passed noise grains plus crackle noise; a pink-noise body with a closing low-pass for compression; a soft sub thump for the heel.",
    expectation: "Passes all gates: transient, broadband, percussive.",
    patch: {
      name: "Footstep on Fresh Snow",
      durationSec: 0.9,
      nodes: [
        { id: "gran", type: "granular_burst", grainCount: 70, spreadSec: 0.24, grainDurationSec: 0.012, sourceType: "noise", freqMin: 1500, freqMax: 7500, densityCurve: "front", seed: 5, startSec: 0.005, level: 0.55 },
        { id: "crk", type: "noise", color: "crackle", seed: 9, density: 900, startSec: 0, durationSec: 0.26, level: 0.7 },
        { id: "bp1", type: "biquad_filter", filterType: "bandpass", freqStart: 2600, freqEnd: 2000, sweepSec: 0.25, q: 0.8 },
        { id: "envC", type: "gain_envelope", attackSec: 0.004, holdSec: 0.03, decaySec: 0.2, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.04, peakGain: 1 },
        { id: "pink", type: "noise", color: "pink", seed: 3, startSec: 0, durationSec: 0.3, level: 0.45 },
        { id: "lp1", type: "biquad_filter", filterType: "lowpass", freqStart: 3200, freqEnd: 700, sweepSec: 0.22, q: 0.9 },
        { id: "envP", type: "gain_envelope", attackSec: 0.008, holdSec: 0.02, decaySec: 0.2, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.05, peakGain: 1 },
        { id: "sub", type: "sub_impact", startFreq: 115, endFreq: 48, dropSec: 0.05, durationSec: 0.14, startSec: 0, level: 0.35 },
      ],
      connections: [
        { from: "gran", to: "master" },
        { from: "crk", to: "bp1" },
        { from: "bp1", to: "envC" },
        { from: "envC", to: "master" },
        { from: "pink", to: "lp1" },
        { from: "lp1", to: "envP" },
        { from: "envP", to: "master" },
        { from: "sub", to: "master" },
      ],
      macros: [
        { id: "crunch", label: "Crunch", value: 0.45, targets: [{ nodeId: "gran", param: "grainCount", min: 15, max: 140, curve: "linear" }] },
        { id: "weight", label: "Weight", value: 0.45, targets: [{ nodeId: "sub", param: "level", min: 0, max: 0.8, curve: "linear" }] },
        { id: "depth", label: "Snow Depth", value: 0.5, targets: [{ nodeId: "lp1", param: "freqEnd", min: 300, max: 1800, curve: "exp" }] },
        { id: "length", label: "Step Length", value: 0.5, targets: [{ nodeId: "gran", param: "spreadSec", min: 0.08, max: 0.4, curve: "linear" }] },
        { id: "bright", label: "Brightness", value: 0.5, targets: [{ nodeId: "bp1", param: "freqStart", min: 1200, max: 5600, curve: "exp" }] },
      ],
    },
  },
  {
    id: "wood-chess",
    num: 3,
    category: "typical",
    title: "Wooden Chess Piece on Marble",
    prompt: "Wooden chess piece placed on a marble board",
    listenLabel: "wooden piece set down on stone",
    tags: ["wood", "wooden", "chess", "piece", "marble", "stone", "tap", "knock", "board", "foley"],
    origin: "hand-authored",
    notes: "Two modal resonators: a short, inharmonic wood body (ratios 1 : 2.58 : 4.92) and a longer, brighter marble plate; a quieter second wood tap 75 ms later is the piece settling. Small room reverb.",
    expectation: "Passes all gates: transient, mid spectrum, percussive.",
    patch: {
      name: "Wooden Chess Piece on Marble",
      durationSec: 1,
      nodes: [
        { id: "wood", type: "modal_resonator", baseFreq: 820, ratios: [1, 2.58, 4.92, 7.1], decays: [0.09, 0.06, 0.04, 0.025], amplitudes: [1, 0.5, 0.35, 0.2], strikeLevel: 0.45, strikeMs: 3, startSec: 0, level: 0.36 },
        { id: "marble", type: "modal_resonator", baseFreq: 1450, ratios: [1, 2.32, 3.9, 5.6, 7.9], decays: [0.35, 0.22, 0.15, 0.1, 0.07], amplitudes: [0.6, 0.45, 0.3, 0.2, 0.12], strikeLevel: 0.18, strikeMs: 2, startSec: 0, level: 0.22 },
        { id: "settle", type: "modal_resonator", baseFreq: 845, ratios: [1, 2.58, 4.92], decays: [0.06, 0.04, 0.03], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.3, strikeMs: 2, startSec: 0.075, level: 0.14 },
        { id: "rev", type: "reverb", decaySec: 0.5, dampingHz: 7000, preDelaySec: 0.008, wetMix: 0.12, seed: 4 },
      ],
      connections: [
        { from: "wood", to: "rev" },
        { from: "marble", to: "rev" },
        { from: "settle", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "hard", label: "Hardness", value: 0.45, targets: [{ nodeId: "wood", param: "strikeLevel", min: 0.05, max: 0.9, curve: "linear" }, { nodeId: "marble", param: "strikeLevel", min: 0.02, max: 0.4, curve: "linear" }] },
        { id: "size", label: "Piece Size", value: 0.5, targets: [{ nodeId: "wood", param: "baseFreq", min: 1300, max: 520, curve: "exp" }, { nodeId: "settle", param: "baseFreq", min: 1340, max: 535, curve: "exp" }] },
        { id: "ring", label: "Board Ring", value: 0.4, targets: [{ nodeId: "marble", param: "level", min: 0, max: 0.55, curve: "linear" }] },
        { id: "bounce", label: "Settle Bounce", value: 0.35, targets: [{ nodeId: "settle", param: "level", min: 0, max: 0.4, curve: "linear" }] },
        { id: "room", label: "Room", value: 0.24, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.5, curve: "linear" }] },
      ],
    },
  },
  {
    id: "ui-chime",
    num: 4,
    category: "typical",
    title: "Sci-Fi UI Confirmation Chime",
    prompt: "Sci-fi UI confirmation chime",
    listenLabel: "UI confirmation chime",
    tags: ["chime", "ui", "confirm", "interface", "bell", "sci-fi", "beep", "menu", "select"],
    origin: "hand-authored",
    notes: "Two harmonic FM bells a fourth apart (E6 then A6, 90 ms later = 'rising = success'), a faint detuned sine shimmer, panned left/right, short delay and reverb.",
    expectation: "Passes all gates: transient, bright, tonal.",
    patch: {
      name: "Sci-Fi UI Confirmation Chime",
      durationSec: 1.8,
      nodes: [
        { id: "fmA", type: "fm_operator", carrierFreq: 1318.5, carrierEndFreq: 1318.5, modRatio: 2, modIndex: 1.2, modDecaySec: 0.28, startSec: 0, durationSec: 0.85, level: 0.36 },
        { id: "envA", type: "gain_envelope", attackSec: 0.003, holdSec: 0, decaySec: 0.48, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.08, peakGain: 1 },
        { id: "panL", type: "panner", pan: -0.35 },
        { id: "fmB", type: "fm_operator", carrierFreq: 1760, carrierEndFreq: 1760, modRatio: 3, modIndex: 0.9, modDecaySec: 0.3, startSec: 0.09, durationSec: 0.9, level: 0.2 },
        { id: "shim", type: "oscillator", waveform: "sine", freqStart: 3520, freqEnd: 3520, detune: 7, startSec: 0.09, durationSec: 0.9, level: 0.05 },
        { id: "envB", type: "gain_envelope", delaySec: 0.09, attackSec: 0.004, holdSec: 0, decaySec: 0.65, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.1, peakGain: 1 },
        { id: "panR", type: "panner", pan: 0.35 },
        { id: "dly", type: "delay", delaySec: 0.13, feedback: 0.25, dampingHz: 6000, wetMix: 0.2 },
        { id: "rev", type: "reverb", decaySec: 0.9, dampingHz: 8000, preDelaySec: 0.01, wetMix: 0.2, seed: 8 },
      ],
      connections: [
        { from: "fmA", to: "envA" },
        { from: "envA", to: "panL" },
        { from: "panL", to: "dly" },
        { from: "fmB", to: "envB" },
        { from: "shim", to: "envB" },
        { from: "envB", to: "panR" },
        { from: "panR", to: "dly" },
        { from: "dly", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "pitch", label: "Pitch", value: 0.5, targets: [{ nodeId: "fmA", param: "carrierFreq", min: 659, max: 2637, curve: "exp" }, { nodeId: "fmA", param: "carrierEndFreq", min: 659, max: 2637, curve: "exp" }, { nodeId: "fmB", param: "carrierFreq", min: 880, max: 3520, curve: "exp" }, { nodeId: "fmB", param: "carrierEndFreq", min: 880, max: 3520, curve: "exp" }] },
        { id: "sparkle", label: "Sparkle", value: 0.3, targets: [{ nodeId: "fmA", param: "modIndex", min: 0, max: 4, curve: "linear" }, { nodeId: "fmB", param: "modIndex", min: 0, max: 3, curve: "linear" }] },
        { id: "gap", label: "Note Gap", value: 0.27, targets: [{ nodeId: "fmB", param: "startSec", min: 0.03, max: 0.25, curve: "linear" }, { nodeId: "envB", param: "delaySec", min: 0.03, max: 0.25, curve: "linear" }] },
        { id: "space", label: "Space", value: 0.33, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.6, curve: "linear" }] },
        { id: "echo", label: "Echo", value: 0.4, targets: [{ nodeId: "dly", param: "wetMix", min: 0, max: 0.5, curve: "linear" }] },
      ],
    },
  },
  {
    id: "rain-tin",
    num: 5,
    category: "typical",
    title: "Rain on a Tin Roof",
    prompt: "Rain on a tin roof",
    listenLabel: "rain on a metal roof",
    tags: ["rain", "roof", "tin", "metal", "drops", "patter", "storm", "weather"],
    origin: "hand-authored",
    notes: "A band-limited pink-noise bed, ~200 tiny noise droplets, sparse sine 'pings' for the metal, a resonant peak at 1.8 kHz for the roof sheet, all under one swell-in / fade-out envelope.",
    expectation: "Passes all gates: medium attack, broadband, noisy.",
    patch: {
      name: "Rain on a Tin Roof",
      durationSec: 4,
      nodes: [
        { id: "bed", type: "noise", color: "pink", seed: 2, startSec: 0, durationSec: 4, level: 0.5 },
        { id: "hp", type: "biquad_filter", filterType: "highpass", freqStart: 120, freqEnd: 120, q: 0.7 },
        { id: "drops", type: "granular_burst", grainCount: 200, spreadSec: 3.6, grainDurationSec: 0.01, sourceType: "noise", freqMin: 2500, freqMax: 9000, densityCurve: "flat", seed: 17, startSec: 0.05, level: 0.32 },
        { id: "pings", type: "granular_burst", grainCount: 70, spreadSec: 3.5, grainDurationSec: 0.05, sourceType: "sine", freqMin: 2200, freqMax: 5200, densityCurve: "flat", seed: 31, startSec: 0.1, level: 0.1 },
        { id: "roof", type: "biquad_filter", filterType: "peaking", freqStart: 1800, freqEnd: 1800, q: 3, filterGainDb: 6 },
        { id: "lp", type: "biquad_filter", filterType: "lowpass", freqStart: 7000, freqEnd: 7000, q: 0.5 },
        { id: "env", type: "gain_envelope", attackSec: 0.12, holdSec: 0.08, decaySec: 0.15, sustainLevel: 0.82, sustainSec: 2.8, releaseSec: 0.75, peakGain: 1 },
        { id: "rev", type: "reverb", decaySec: 0.6, dampingHz: 6000, preDelaySec: 0.005, wetMix: 0.15, seed: 6 },
      ],
      connections: [
        { from: "bed", to: "hp" },
        { from: "hp", to: "lp" },
        { from: "drops", to: "roof" },
        { from: "pings", to: "roof" },
        { from: "roof", to: "lp" },
        { from: "lp", to: "env" },
        { from: "env", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "intensity", label: "Intensity", value: 0.55, targets: [{ nodeId: "drops", param: "grainCount", min: 60, max: 300, curve: "linear" }] },
        { id: "ring", label: "Roof Ring", value: 0.4, targets: [{ nodeId: "pings", param: "level", min: 0, max: 0.3, curve: "linear" }] },
        { id: "dist", label: "Distance", value: 0.25, targets: [{ nodeId: "lp", param: "freqStart", min: 11000, max: 1500, curve: "exp" }, { nodeId: "lp", param: "freqEnd", min: 11000, max: 1500, curve: "exp" }] },
        { id: "bed", label: "Bed", value: 0.67, targets: [{ nodeId: "bed", param: "level", min: 0, max: 0.6, curve: "linear" }] },
        { id: "space", label: "Space", value: 0.3, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.5, curve: "linear" }] },
      ],
    },
  },
  {
    id: "retro-explosion",
    num: 6,
    category: "typical",
    title: "Retro 8-Bit Explosion",
    prompt: "Retro 8-bit explosion",
    listenLabel: "retro video game explosion",
    tags: ["explosion", "explode", "boom", "blast", "retro", "8-bit", "chiptune", "arcade", "game", "destroy"],
    origin: "hand-authored",
    notes: "White noise and a falling square wave through a bitcrusher and a closing low-pass, brown-noise rumble, and a sub impact for the boom.",
    expectation: "Passes all gates: transient, broadband, noisy.",
    patch: {
      name: "Retro 8-Bit Explosion",
      durationSec: 1.8,
      nodes: [
        { id: "white", type: "noise", color: "white", seed: 13, startSec: 0, durationSec: 1.4, level: 0.42 },
        { id: "sq", type: "oscillator", waveform: "square", freqStart: 220, freqEnd: 40, pitchCurve: "exp", pitchRampSec: 0.4, startSec: 0, durationSec: 0.5, level: 0.14 },
        { id: "crush", type: "waveshaper", curve: "bitcrush", drive: 30, mix: 1 },
        { id: "lp", type: "biquad_filter", filterType: "lowpass", freqStart: 6500, freqEnd: 450, sweepSec: 1.2, q: 1.2 },
        { id: "brown", type: "noise", color: "brown", seed: 14, startSec: 0, durationSec: 1.4, level: 0.28 },
        { id: "env", type: "gain_envelope", attackSec: 0.002, holdSec: 0.03, decaySec: 1.1, sustainLevel: 0.001, sustainSec: 0, releaseSec: 0.1, peakGain: 1 },
        { id: "sub", type: "sub_impact", startFreq: 150, endFreq: 35, dropSec: 0.25, durationSec: 0.6, startSec: 0, level: 0.36 },
      ],
      connections: [
        { from: "white", to: "crush" },
        { from: "sq", to: "crush" },
        { from: "crush", to: "lp" },
        { from: "lp", to: "env" },
        { from: "brown", to: "env" },
        { from: "env", to: "master" },
        { from: "sub", to: "master" },
      ],
      macros: [
        { id: "size", label: "Size", value: 0.55, targets: [{ nodeId: "env", param: "decaySec", min: 0.3, max: 1.6, curve: "exp" }, { nodeId: "sub", param: "durationSec", min: 0.2, max: 0.9, curve: "linear" }] },
        { id: "crunch", label: "Crunch", value: 0.6, targets: [{ nodeId: "crush", param: "drive", min: 1, max: 50, curve: "linear" }] },
        { id: "rumble", label: "Rumble", value: 0.55, targets: [{ nodeId: "brown", param: "level", min: 0, max: 0.9, curve: "linear" }] },
        { id: "bright", label: "Brightness", value: 0.5, targets: [{ nodeId: "lp", param: "freqStart", min: 1500, max: 14000, curve: "exp" }] },
        { id: "boom", label: "Boom", value: 0.6, targets: [{ nodeId: "sub", param: "level", min: 0, max: 0.9, curve: "linear" }] },
      ],
    },
  },
  {
    id: "vocal-pew",
    num: 7,
    category: "typical",
    title: "Vocal Sketch: “pew… pew-pew” + laser",
    prompt: "Laser ricochet",
    listenLabel: "laser gun shots",
    tags: ["laser", "pew", "shot", "zap", "gun", "sci-fi", "vocal"],
    origin: "hand-authored",
    sketchId: "pew",
    notes: "The imitation's envelope drives the output level and its relative pitch contour bends both the FM laser and the sine zap. Fixed pitch ramps are nearly flat so they don't fight the voice.",
    expectation: "Passes Gates A–D: the laser fires on the imitation's three syllables and bends with its pitch.",
    patch: pewPatch,
  },
  {
    id: "color-purple",
    num: 8,
    category: "confusing",
    title: "“The sound of the color purple”",
    prompt: "The sound of the color purple",
    tags: ["abstract", "color", "purple", "synesthesia", "pad", "drone", "mood"],
    origin: "hand-authored",
    notes: "Acoustic translation: purple mixes red (warm, low) and blue (cool, high). So: a soft G-minor triad of detuned triangle waves (warm, slightly melancholic), a cool sine shimmer two octaves up with slow tremolo, a velvet low-pass, a slow swell and a long reverb.",
    expectation: "No keyword rule exists for colors, so Gate C uses the designer-declared target (marked 'LLM-declared' in the UI) — an honest signal that intent here is subjective.",
    declaredTarget: { durationRangeSec: [1.5, 5], attackClass: "swell", spectralClass: "mid", characterClass: "tonal" },
    patch: {
      name: "The Color Purple",
      durationSec: 4.5,
      nodes: [
        { id: "g3", type: "oscillator", waveform: "triangle", freqStart: 196, freqEnd: 196, detune: -6, startSec: 0, durationSec: 4.2, level: 0.18 },
        { id: "bb3", type: "oscillator", waveform: "triangle", freqStart: 233.1, freqEnd: 233.1, detune: 5, startSec: 0, durationSec: 4.2, level: 0.18 },
        { id: "d4", type: "oscillator", waveform: "triangle", freqStart: 392, freqEnd: 392, detune: -3, startSec: 0, durationSec: 4.2, level: 0.22 },
        { id: "shim", type: "oscillator", waveform: "sine", freqStart: 1174.7, freqEnd: 1174.7, startSec: 0.3, durationSec: 3.9, level: 0.09 },
        { id: "trem", type: "lfo", rateHz: 0.7, depth: 0.03, waveform: "sine", targetNodeId: "shim", targetParam: "gain" },
        { id: "lp", type: "biquad_filter", filterType: "lowpass", freqStart: 2200, freqEnd: 2200, q: 0.6 },
        { id: "env", type: "gain_envelope", attackSec: 0.9, holdSec: 0, decaySec: 0.3, sustainLevel: 0.85, sustainSec: 1.8, releaseSec: 1, peakGain: 1 },
        { id: "rev", type: "reverb", decaySec: 2, dampingHz: 5000, preDelaySec: 0.03, wetMix: 0.35, seed: 19 },
      ],
      connections: [
        { from: "g3", to: "lp" },
        { from: "bb3", to: "lp" },
        { from: "d4", to: "lp" },
        { from: "shim", to: "lp" },
        { from: "lp", to: "env" },
        { from: "env", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "warmth", label: "Warmth", value: 0.5, targets: [{ nodeId: "lp", param: "freqStart", min: 600, max: 4200, curve: "exp" }, { nodeId: "lp", param: "freqEnd", min: 600, max: 4200, curve: "exp" }] },
        { id: "cool", label: "Cool Shimmer", value: 0.4, targets: [{ nodeId: "shim", param: "level", min: 0, max: 0.12, curve: "linear" }] },
        { id: "swell", label: "Swell", value: 0.45, targets: [{ nodeId: "env", param: "attackSec", min: 0.2, max: 1.8, curve: "exp" }] },
        { id: "space", label: "Space", value: 0.5, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.7, curve: "linear" }] },
      ],
    },
  },
  {
    id: "anxious-elevator",
    num: 9,
    category: "confusing",
    title: "“Anxious elevator arriving slightly too late”",
    prompt: "Anxious elevator arriving slightly too late",
    listenLabel: "elevator arriving",
    tags: ["elevator", "lift", "arrive", "ding", "motor", "hum", "building"],
    origin: "hand-authored",
    notes: "A narrative in three timed stages: a flickering fluorescent hum while waiting, a late two-note chime that lands a semitone flat (anxious), then a heavy door rumble ending in a thud.",
    expectation: "Tests sequencing with time offsets. No rule matches 'elevator', so Gate C uses the declared target (swell attack as the narrative builds to the door thud).",
    declaredTarget: { durationRangeSec: [3, 5.5], attackClass: "swell", spectralClass: "mid", characterClass: "hybrid" },
    patch: {
      name: "Anxious Elevator",
      durationSec: 5,
      nodes: [
        { id: "hum", type: "oscillator", waveform: "sawtooth", freqStart: 120, freqEnd: 120, startSec: 0, durationSec: 3.2, level: 0.09 },
        { id: "humBp", type: "biquad_filter", filterType: "bandpass", freqStart: 240, freqEnd: 240, q: 1.5 },
        { id: "flicker", type: "lfo", rateHz: 9, depth: 0.02, waveform: "square", targetNodeId: "hum", targetParam: "gain" },
        { id: "envHum", type: "gain_envelope", attackSec: 0.15, holdSec: 0, decaySec: 0.05, sustainLevel: 1, sustainSec: 2.7, releaseSec: 0.3, peakGain: 1 },
        { id: "ch1", type: "fm_operator", carrierFreq: 880, carrierEndFreq: 880, modRatio: 3.5, modIndex: 2, modDecaySec: 0.4, startSec: 2.4, durationSec: 0.8, level: 0.2 },
        { id: "envCh1", type: "gain_envelope", delaySec: 2.4, attackSec: 0.003, decaySec: 0.7, sustainLevel: 0.001, releaseSec: 0.05, peakGain: 1 },
        { id: "ch2", type: "fm_operator", carrierFreq: 830.6, carrierEndFreq: 825, modRatio: 3.5, modIndex: 2, modDecaySec: 0.4, startSec: 2.62, durationSec: 0.9, level: 0.18 },
        { id: "envCh2", type: "gain_envelope", delaySec: 2.62, attackSec: 0.003, decaySec: 0.8, sustainLevel: 0.001, releaseSec: 0.05, peakGain: 1 },
        { id: "door", type: "noise", color: "brown", seed: 23, startSec: 2.9, durationSec: 1.3, level: 0.6 },
        { id: "doorLp", type: "biquad_filter", filterType: "lowpass", freqStart: 420, freqEnd: 420, q: 0.9 },
        { id: "envDoor", type: "gain_envelope", delaySec: 2.9, attackSec: 0.15, holdSec: 0, decaySec: 0.6, sustainLevel: 0.35, sustainSec: 0.25, releaseSec: 0.25, peakGain: 1 },
        { id: "thud", type: "sub_impact", startFreq: 95, endFreq: 40, dropSec: 0.06, durationSec: 0.35, startSec: 4.05, level: 0.55 },
        { id: "rev", type: "reverb", decaySec: 1.1, dampingHz: 5000, preDelaySec: 0.02, wetMix: 0.25, seed: 29 },
      ],
      connections: [
        { from: "hum", to: "humBp" },
        { from: "humBp", to: "envHum" },
        { from: "envHum", to: "rev" },
        { from: "ch1", to: "envCh1" },
        { from: "envCh1", to: "rev" },
        { from: "ch2", to: "envCh2" },
        { from: "envCh2", to: "rev" },
        { from: "door", to: "doorLp" },
        { from: "doorLp", to: "envDoor" },
        { from: "envDoor", to: "rev" },
        { from: "thud", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "late", label: "Lateness", value: 0.5, targets: [{ nodeId: "envHum", param: "sustainSec", min: 1.2, max: 2.7, curve: "linear" }] },
        { id: "tension", label: "Tension", value: 0.5, targets: [{ nodeId: "ch1", param: "modIndex", min: 0.5, max: 4, curve: "linear" }, { nodeId: "ch2", param: "modIndex", min: 0.5, max: 4, curve: "linear" }] },
        { id: "weight", label: "Door Weight", value: 0.6, targets: [{ nodeId: "thud", param: "level", min: 0, max: 0.9, curve: "linear" }] },
        { id: "shaft", label: "Shaft Echo", value: 0.36, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.7, curve: "linear" }] },
      ],
    },
  },
  {
    id: "pin-drop",
    num: 10,
    category: "confusing",
    title: "“Complete silence, then a tiny pin drop”",
    prompt: "Complete silence, then a tiny pin drop",
    listenLabel: "small pin dropping",
    tags: ["pin", "drop", "tiny", "metal", "tink", "silence", "small"],
    origin: "hand-authored",
    notes: "1.2 s of true silence, then a tiny metal modal hit with two smaller bounces. Deliberately very quiet: it tests whether Gate B confuses a quiet transient with a silent patch.",
    expectation: "Gate B uses the quiet threshold (-46 dBFS) because the prompt asks for a tiny sound, so the patch passes instead of being 'repaired' into a loud ping.",
    patch: {
      name: "Silence, then a Pin Drop",
      durationSec: 2.2,
      nodes: [
        { id: "pin", type: "modal_resonator", baseFreq: 3900, ratios: [1, 2.76, 5.4], decays: [0.45, 0.28, 0.14], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.4, strikeMs: 2, startSec: 1.2, level: 0.0065 },
        { id: "b1", type: "modal_resonator", baseFreq: 3900, ratios: [1, 2.76, 5.4], decays: [0.3, 0.18, 0.1], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.3, strikeMs: 1.5, startSec: 1.33, level: 0.0026 },
        { id: "b2", type: "modal_resonator", baseFreq: 3900, ratios: [1, 2.76, 5.4], decays: [0.2, 0.12, 0.08], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.2, strikeMs: 1, startSec: 1.4, level: 0.0013 },
        { id: "rev", type: "reverb", decaySec: 0.7, dampingHz: 8000, preDelaySec: 0.005, wetMix: 0.3, seed: 33 },
      ],
      connections: [
        { from: "pin", to: "rev" },
        { from: "b1", to: "rev" },
        { from: "b2", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "loud", label: "Loudness", value: 0.15, targets: [{ nodeId: "pin", param: "level", min: 0.003, max: 0.12, curve: "exp" }] },
        { id: "pitch", label: "Pin Size", value: 0.5, targets: [{ nodeId: "pin", param: "baseFreq", min: 6000, max: 2500, curve: "exp" }, { nodeId: "b1", param: "baseFreq", min: 6000, max: 2500, curve: "exp" }, { nodeId: "b2", param: "baseFreq", min: 6000, max: 2500, curve: "exp" }] },
        { id: "room", label: "Room", value: 0.43, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.7, curve: "linear" }] },
      ],
    },
  },
  {
    id: "vocal-beatbox-rain",
    num: 11,
    category: "confusing",
    title: "Vocal Sketch conflict: beatbox + “rain on a tin roof”",
    prompt: "Rain on a tin roof",
    listenLabel: "rain on a metal roof",
    tags: ["rain", "roof", "rhythm", "beatbox", "drops", "gusts"],
    origin: "hand-authored",
    sketchId: "beatbox",
    notes: "The rhythm says 'drum loop', the text says 'rain'. The design keeps the rain timbre and uses the onsets to cluster droplets into gusts, with the bed loosely following the imitation's envelope, instead of playing drums.",
    expectation: "The rain rule expects a gradual onset, the imitation demands hits. With a sketch the voice owns timing: Gate C checks only the rain timbre and shows attack as 'from voice', and Gate D checks the rhythm. All gates pass.",
    patch: {
      name: "Rhythmic Rain Gusts",
      durationSec: 1.6,
      nodes: [
        { id: "drops", type: "granular_burst", grainCount: 120, spreadSec: 1, grainDurationSec: 0.012, sourceType: "noise", freqMin: 2500, freqMax: 9000, densityCurve: "onsets", seed: 41, startSec: 0, level: 0.5 },
        { id: "pings", type: "granular_burst", grainCount: 28, spreadSec: 1, grainDurationSec: 0.05, sourceType: "sine", freqMin: 2200, freqMax: 5200, densityCurve: "onsets", seed: 43, startSec: 0, level: 0.14 },
        { id: "bed", type: "noise", color: "pink", seed: 45, startSec: 0, durationSec: 1.4, level: 0.55 },
        { id: "hp", type: "biquad_filter", filterType: "highpass", freqStart: 80, freqEnd: 80, q: 0.7 },
        { id: "envBed", type: "gain_envelope", attackSec: 0.01, decaySec: 0.02, sustainLevel: 1, sustainSec: 1.25, releaseSec: 0.12, peakGain: 1 },
        { id: "roof", type: "biquad_filter", filterType: "peaking", freqStart: 1800, freqEnd: 1800, q: 3, filterGainDb: 6 },
        { id: "rev", type: "reverb", decaySec: 0.5, dampingHz: 6000, preDelaySec: 0.005, wetMix: 0.12, seed: 47 },
      ],
      connections: [
        { from: "drops", to: "roof" },
        { from: "pings", to: "roof" },
        { from: "bed", to: "hp" },
        { from: "hp", to: "envBed" },
        { from: "envBed", to: "roof" },
        { from: "roof", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "gust", label: "Gust Density", value: 0.5, targets: [{ nodeId: "drops", param: "grainCount", min: 30, max: 240, curve: "linear" }] },
        { id: "ring", label: "Roof Ring", value: 0.45, targets: [{ nodeId: "pings", param: "level", min: 0, max: 0.3, curve: "linear" }] },
        { id: "bed", label: "Bed", value: 0.55, targets: [{ nodeId: "bed", param: "level", min: 0, max: 0.7, curve: "linear" }] },
      ],
      bindings: [
        { source: "onsets", targetNodeId: "drops", depth: 1 },
        { source: "onsets", targetNodeId: "pings", depth: 1 },
        { source: "envelope", targetNodeId: "envBed", depth: 0.96 },
        { source: "envelope", targetNodeId: "roof", depth: 0.85 },
      ],
    },
  },
  {
    id: "speech-hello",
    num: 12,
    category: "failure",
    title: "“A human voice clearly saying ‘Hello world’”",
    prompt: "A human voice clearly saying 'Hello world'",
    origin: "hand-authored",
    notes: "Best effort: a 120 Hz sawtooth 'glottis' through two sweeping formant band-passes (heh → loh → wer → ld) with per-syllable envelopes.",
    expectation: "Expected FAIL: it sounds like a robotic vowel glide, not intelligible words. Gates B/C can't measure intelligibility, which is why the limitation banner and the listening test matter.",
    patch: {
      name: "Robotic 'Hello world' attempt",
      durationSec: 1.6,
      nodes: [
        { id: "glot", type: "oscillator", waveform: "sawtooth", freqStart: 130, freqEnd: 105, pitchCurve: "linear", pitchRampSec: 1.3, startSec: 0, durationSec: 1.35, level: 0.35 },
        { id: "f1", type: "biquad_filter", filterType: "bandpass", freqStart: 600, freqEnd: 450, sweepSec: 1.2, q: 6 },
        { id: "f2", type: "biquad_filter", filterType: "bandpass", freqStart: 1900, freqEnd: 900, sweepSec: 1.2, q: 8 },
        { id: "env", type: "gain_envelope", attackSec: 0.04, holdSec: 0.2, decaySec: 0.2, sustainLevel: 0.6, sustainSec: 0.6, releaseSec: 0.2, peakGain: 1.6 },
      ],
      connections: [
        { from: "glot", to: "f1" },
        { from: "glot", to: "f2" },
        { from: "f1", to: "env" },
        { from: "f2", to: "env" },
        { from: "env", to: "master" },
      ],
      macros: [
        { id: "pitch", label: "Voice Pitch", value: 0.5, targets: [{ nodeId: "glot", param: "freqStart", min: 80, max: 220, curve: "exp" }] },
        { id: "formant", label: "Formant Shift", value: 0.5, targets: [{ nodeId: "f2", param: "freqStart", min: 1200, max: 2600, curve: "exp" }] },
      ],
    },
  },
  {
    id: "violin-bach",
    num: 13,
    category: "failure",
    title: "“Solo Stradivarius violin playing Bach”",
    prompt: "Solo Stradivarius violin playing Bach",
    origin: "hand-authored",
    notes: "Best effort: three bowed-style sawtooth notes with delayed vibrato, a body resonance peak and a hall reverb.",
    expectation: "Expected FAIL: sounds like a synth organ. Bowing (stick-slip friction), expressive phrasing and body radiation aren't modelled.",
    patch: {
      name: "Synthetic 'violin' attempt",
      durationSec: 3.6,
      nodes: [
        { id: "n1", type: "oscillator", waveform: "sawtooth", freqStart: 587.3, freqEnd: 587.3, startSec: 0, durationSec: 0.9, level: 0.2 },
        { id: "e1", type: "gain_envelope", attackSec: 0.12, decaySec: 0.1, sustainLevel: 0.8, sustainSec: 0.5, releaseSec: 0.15, peakGain: 1 },
        { id: "n2", type: "oscillator", waveform: "sawtooth", freqStart: 554.4, freqEnd: 554.4, startSec: 0.85, durationSec: 0.9, level: 0.2 },
        { id: "e2", type: "gain_envelope", delaySec: 0.85, attackSec: 0.12, decaySec: 0.1, sustainLevel: 0.8, sustainSec: 0.5, releaseSec: 0.15, peakGain: 1 },
        { id: "n3", type: "oscillator", waveform: "sawtooth", freqStart: 587.3, freqEnd: 587.3, startSec: 1.7, durationSec: 1.3, level: 0.2 },
        { id: "e3", type: "gain_envelope", delaySec: 1.7, attackSec: 0.12, decaySec: 0.1, sustainLevel: 0.8, sustainSec: 0.85, releaseSec: 0.3, peakGain: 1 },
        { id: "vib", type: "lfo", rateHz: 5.5, depth: 6, waveform: "sine", targetNodeId: "n3", targetParam: "frequency" },
        { id: "body", type: "biquad_filter", filterType: "peaking", freqStart: 2800, freqEnd: 2800, q: 1.5, filterGainDb: 6 },
        { id: "lp", type: "biquad_filter", filterType: "lowpass", freqStart: 4500, freqEnd: 4500, q: 0.7 },
        { id: "rev", type: "reverb", decaySec: 1.8, dampingHz: 6000, preDelaySec: 0.03, wetMix: 0.3, seed: 51 },
      ],
      connections: [
        { from: "n1", to: "e1" },
        { from: "n2", to: "e2" },
        { from: "n3", to: "e3" },
        { from: "e1", to: "body" },
        { from: "e2", to: "body" },
        { from: "e3", to: "body" },
        { from: "body", to: "lp" },
        { from: "lp", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "bright", label: "Brightness", value: 0.5, targets: [{ nodeId: "lp", param: "freqStart", min: 1500, max: 9000, curve: "exp" }, { nodeId: "lp", param: "freqEnd", min: 1500, max: 9000, curve: "exp" }] },
        { id: "hall", label: "Hall", value: 0.43, targets: [{ nodeId: "rev", param: "wetMix", min: 0, max: 0.7, curve: "linear" }] },
      ],
    },
  },
  {
    id: "coffee-shop",
    num: 14,
    category: "failure",
    title: "“Crowded coffee shop with 20 distinct conversations”",
    prompt: "Crowded coffee shop with 20 distinct conversations",
    origin: "hand-authored",
    notes: "Best effort: two band-passed pink-noise murmur layers with syllable-rate LFOs, three glass clinks, a room reverb.",
    expectation: "Expected FAIL: a generic murmur bed and cup clinks, with zero distinct, understandable conversations.",
    patch: {
      name: "Coffee shop murmur attempt",
      durationSec: 4,
      nodes: [
        { id: "m1", type: "noise", color: "pink", seed: 61, startSec: 0, durationSec: 4, level: 0.5 },
        { id: "bp1", type: "biquad_filter", filterType: "bandpass", freqStart: 500, freqEnd: 500, q: 1.2 },
        { id: "syl1", type: "lfo", rateHz: 4, depth: 0.15, waveform: "triangle", targetNodeId: "m1", targetParam: "gain" },
        { id: "m2", type: "noise", color: "pink", seed: 62, startSec: 0, durationSec: 4, level: 0.35 },
        { id: "bp2", type: "biquad_filter", filterType: "bandpass", freqStart: 1500, freqEnd: 1500, q: 1.5 },
        { id: "syl2", type: "lfo", rateHz: 5.3, depth: 0.12, waveform: "triangle", targetNodeId: "m2", targetParam: "gain" },
        { id: "env", type: "gain_envelope", attackSec: 0.4, decaySec: 0.05, sustainLevel: 1, sustainSec: 2.8, releaseSec: 0.7, peakGain: 1 },
        { id: "c1", type: "modal_resonator", baseFreq: 2600, ratios: [1, 2.3, 4.1], decays: [0.4, 0.25, 0.15], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.3, strikeMs: 2, startSec: 0.8, level: 0.07 },
        { id: "c2", type: "modal_resonator", baseFreq: 3100, ratios: [1, 2.3, 4.1], decays: [0.35, 0.2, 0.12], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.3, strikeMs: 2, startSec: 2.1, level: 0.05 },
        { id: "c3", type: "modal_resonator", baseFreq: 2400, ratios: [1, 2.3, 4.1], decays: [0.4, 0.25, 0.15], amplitudes: [1, 0.5, 0.3], strikeLevel: 0.3, strikeMs: 2, startSec: 3, level: 0.06 },
        { id: "rev", type: "reverb", decaySec: 1, dampingHz: 5000, preDelaySec: 0.01, wetMix: 0.3, seed: 63 },
      ],
      connections: [
        { from: "m1", to: "bp1" },
        { from: "m2", to: "bp2" },
        { from: "bp1", to: "env" },
        { from: "bp2", to: "env" },
        { from: "env", to: "rev" },
        { from: "c1", to: "rev" },
        { from: "c2", to: "rev" },
        { from: "c3", to: "rev" },
        { from: "rev", to: "master" },
      ],
      macros: [
        { id: "crowd", label: "Crowd", value: 0.5, targets: [{ nodeId: "m1", param: "level", min: 0, max: 0.9, curve: "linear" }] },
        { id: "clink", label: "Clinks", value: 0.5, targets: [{ nodeId: "c1", param: "level", min: 0, max: 0.14, curve: "linear" }] },
      ],
    },
  },
  {
    id: "vocal-whisper",
    num: 15,
    category: "failure",
    title: "Vocal Sketch in a noisy room / whispered",
    prompt: "Laser ricochet",
    origin: "hand-authored",
    sketchId: "whisper",
    notes: "Same laser design as case 7, but driven by a whispered, noisy imitation: no voiced pitch, a raised noise floor and soft syllable edges.",
    expectation: "Expected FAIL: pitch confidence collapses (pitch check is skipped instead of following garbage), Gate D flags the low-SNR noisy contour and spurious noise onsets, and Gate C catches the smeared attack.",
    patch: { ...pewPatch, name: "Laser from a whispered sketch" },
  },
];

export const LAB_CASES: LabCase[] = BASE_LAB_CASES.map((c) => {
  const trace = RECORDED_TRACES[c.id];
  return trace ? { ...c, trace } : c;
});

/** A Lab case or a hero library preset, by id. */
export function getCase(id: string): LabCase | undefined {
  return LAB_CASES.find((c) => c.id === id) ?? SFX_LIBRARY.find((c) => c.id === id);
}

/** Return a case's PatchInput with its bundled RuntimeSketch attached (if applicable). */
export function resolveCasePatch(labCase: LabCase): PatchInput {
  if (!labCase.sketchId) return labCase.patch;
  return {
    ...labCase.patch,
    sketch: getSketchFixture(labCase.sketchId).runtimeSketch,
  };
}

/** Return a case's recorded LLM patch with its bundled RuntimeSketch attached (if recorded). */
export function resolveRecordedLlmPatch(labCase: LabCase): Patch | PatchInput | null {
  if (!labCase.trace?.patch) return null;
  if (!labCase.sketchId) return labCase.trace.patch;
  return {
    ...labCase.trace.patch,
    sketch: getSketchFixture(labCase.sketchId).runtimeSketch,
  };
}
