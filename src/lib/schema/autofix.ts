import {
  BINDING_TARGETS,
  DETUNE_PARAM_TYPES,
  FREQ_PARAM_TYPES,
  GAIN_PARAM_TYPES,
} from "@/lib/analysis/gates";
import type {
  ContourBinding,
  Connection,
  Macro,
  MacroTarget,
  NodeType,
  Patch,
  PatchNode,
} from "@/lib/dsp/runtime";
import { numericParams, SOURCE_NODE_TYPES } from "@/lib/schema/patch";

/**
 * Deterministic repair of structural slips that LLMs make often (measured on live
 * Gemini runs, Dec 9, 2026): macro params written as "frequency" / "osc1.frequency",
 * contour bindings aimed at incompatible nodes, a node named "master", and edges or
 * references to nodes that do not exist. These are fixed like a compiler's error
 * recovery instead of costing a full LLM repair round trip. Every change is
 * reported in `fixes` so the UI and eval logs show exactly what was altered.
 *
 * Only structure is touched. Acoustic problems (silence, clipping, intent, contour
 * match) are still left to Gates B–D and the LLM repair loop.
 */
export interface AutoFixResult {
  patch: Patch;
  fixes: string[];
}

type ParamMap = Partial<Record<NodeType, string>>;

const FREQ: ParamMap = {
  oscillator: "freqStart",
  fm_operator: "carrierFreq",
  modal_resonator: "baseFreq",
  sub_impact: "startFreq",
  granular_burst: "freqMax",
  biquad_filter: "freqStart",
  lfo: "rateHz",
};
const LEVEL: ParamMap = {
  oscillator: "level",
  noise: "level",
  fm_operator: "level",
  modal_resonator: "level",
  sub_impact: "level",
  granular_burst: "level",
  gain_envelope: "peakGain",
  waveshaper: "mix",
  delay: "wetMix",
  reverb: "wetMix",
  lfo: "depth",
};
const MIX: ParamMap = { waveshaper: "mix", delay: "wetMix", reverb: "wetMix" };
const DECAY: ParamMap = {
  gain_envelope: "decaySec",
  reverb: "decaySec",
  delay: "delaySec",
  fm_operator: "modDecaySec",
  sub_impact: "durationSec",
  oscillator: "durationSec",
  noise: "durationSec",
  granular_burst: "spreadSec",
};
const DURATION: ParamMap = {
  oscillator: "durationSec",
  noise: "durationSec",
  fm_operator: "durationSec",
  sub_impact: "durationSec",
  granular_burst: "spreadSec",
};

/** Normalized alias (lowercase letters only) → per-type parameter. */
const ALIASES: Record<string, ParamMap> = {};
const alias = (names: string[], map: ParamMap) => names.forEach((n) => (ALIASES[n] = map));
alias(["frequency", "freq", "pitch", "cutoff", "cutofffrequency", "tone", "hz", "note", "carrier", "basefrequency"], FREQ);
alias(["gain", "volume", "amplitude", "amp", "loudness", "output", "level"], LEVEL);
alias(["mix", "wet", "wetness", "drywet", "wetlevel", "amount", "wetdry"], MIX);
alias(["decay", "decaytime", "tail", "size", "roomsize", "space", "time"], DECAY);
alias(["duration", "length"], DURATION);
alias(["attack", "attacktime"], { gain_envelope: "attackSec" });
alias(["release", "releasetime"], { gain_envelope: "releaseSec" });
alias(["sustain"], { gain_envelope: "sustainLevel" });
alias(["hold"], { gain_envelope: "holdSec" });
alias(["q", "resonance", "res", "bandwidth", "emphasis"], { biquad_filter: "q" });
alias(["rate", "speed"], { lfo: "rateHz" });
alias(["depth", "intensity"], { lfo: "depth" });
alias(["drive", "distortion", "crunch", "saturation", "grit"], { waveshaper: "drive" });
alias(["feedback", "repeats", "regen"], { delay: "feedback" });
alias(["pan", "stereo", "position", "balance"], { panner: "pan" });
alias(["index", "modulation", "modindex", "brightness", "harshness"], { fm_operator: "modIndex" });
alias(["ratio", "modratio", "harmonicity"], { fm_operator: "modRatio" });
alias(["density", "grains", "count", "grain"], { granular_burst: "grainCount", noise: "density" });
alias(["damping", "dampinghz"], { delay: "dampingHz", reverb: "dampingHz" });
alias(["predelay"], { reverb: "preDelaySec" });
alias(["sweep", "sweeptime"], { biquad_filter: "sweepSec" });
alias(["drop", "droptime"], { sub_impact: "dropSec" });
alias(["strike", "hardness", "impact"], { modal_resonator: "strikeLevel", sub_impact: "level" });

const normKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

function resolveParam(node: PatchNode, rawParam: string): string | null {
  const valid = numericParams(node.type);
  const last = rawParam.includes(".") ? rawParam.slice(rawParam.lastIndexOf(".") + 1) : rawParam;
  if (valid.includes(last)) return last;
  const ci = valid.find((p) => p.toLowerCase() === last.toLowerCase());
  if (ci) return ci;
  const key = normKey(last);
  for (const candidate of [key, key.replace(/(sec|hz|db|ms)$/, "")]) {
    const mapped = ALIASES[candidate]?.[node.type];
    if (mapped && valid.includes(mapped)) return mapped;
  }
  return null;
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base;
  let i = 2;
  while (taken.has(id) || id === "master") id = `${base}_${i++}`;
  taken.add(id);
  return id;
}

function adjacency(connections: Connection[]): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const c of connections) {
    if (!adj.has(c.from)) adj.set(c.from, []);
    adj.get(c.from)!.push(c.to);
  }
  return adj;
}

function reachable(adj: Map<string, string[]>, from: string, target: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(adj.get(id) ?? []));
  }
  return false;
}

/** The processor feeding master that carries the most sources (prefers gain_envelope). */
function findMainBus(nodes: PatchNode[], connections: Connection[]): PatchNode | null {
  const adj = adjacency(connections);
  const sources = nodes.filter((n) => SOURCE_NODE_TYPES.includes(n.type));
  let best: PatchNode | null = null;
  let bestScore = -1;
  for (const n of nodes) {
    if (SOURCE_NODE_TYPES.includes(n.type) || n.type === "lfo") continue;
    if (!(adj.get(n.id) ?? []).includes("master")) continue;
    const upstream = sources.filter((s) => reachable(adj, s.id, n.id)).length;
    const score = upstream * 10 + (n.type === "gain_envelope" ? 1 : 0);
    if (score > bestScore) {
      best = n;
      bestScore = score;
    }
  }
  return best;
}

function sourceLevel(n: PatchNode): number {
  return "level" in n && typeof n.level === "number" ? n.level : 0;
}

export function autoFixPatch(input: Patch): AutoFixResult {
  const fixes: string[] = [];
  let nodes: PatchNode[] = input.nodes.map((n) => ({ ...n }) as PatchNode);
  let connections: Connection[] = input.connections.map((c) => ({ ...c }));
  let macros: Macro[] = input.macros.map((m) => ({ ...m, targets: m.targets.map((t) => ({ ...t })) }));
  let bindings: ContourBinding[] = input.bindings.map((b) => ({ ...b }));

  // 1. Node IDs: a node called "master" collides with the output; duplicates are ambiguous.
  const taken = new Set(nodes.map((n) => n.id).filter((id) => id !== "master" && id.trim()));
  const seenIds = new Set<string>();
  let masterHandled = false;
  nodes = nodes.map((n) => {
    if (n.id === "master" && !masterHandled) {
      masterHandled = true;
      const newId = uniqueId("master_bus", taken);
      const isProcessor = !SOURCE_NODE_TYPES.includes(n.type) && n.type !== "lfo";
      // Nodes fed BY this node: their edges into "master" are the real output.
      const adj = adjacency(connections);
      const downstream = new Set<string>();
      const stack = [...(adj.get("master") ?? [])];
      while (stack.length) {
        const id = stack.pop()!;
        if (id === "master" || downstream.has(id)) continue;
        downstream.add(id);
        stack.push(...(adj.get(id) ?? []));
      }
      // A processor named "master" was meant as the final bus: other edges into "master" feed it.
      connections = connections.map((c) => ({
        from: c.from === "master" ? newId : c.from,
        to: c.to === "master" && isProcessor && !downstream.has(c.from) ? newId : c.to,
      }));
      macros = macros.map((m) => ({
        ...m,
        targets: m.targets.map((t) => (t.nodeId === "master" ? { ...t, nodeId: newId } : t)),
      }));
      bindings = bindings.map((b) => (b.targetNodeId === "master" ? { ...b, targetNodeId: newId } : b));
      if (!connections.some((c) => c.from === newId)) connections.push({ from: newId, to: "master" });
      fixes.push(`Renamed node 'master' to '${newId}' ('master' is reserved for the output)`);
      seenIds.add(newId);
      return { ...n, id: newId } as PatchNode;
    }
    if (!n.id.trim() || n.id === "master" || seenIds.has(n.id)) {
      const newId = uniqueId(n.id.trim() || n.type, taken);
      fixes.push(`Renamed duplicate or empty node ID '${n.id}' to '${newId}'`);
      seenIds.add(newId);
      return { ...n, id: newId } as PatchNode;
    }
    seenIds.add(n.id);
    return n;
  });
  nodes = nodes.map((n) =>
    n.type === "lfo" && n.targetNodeId === "master" && masterHandled
      ? ({ ...n, targetNodeId: nodes.find((x) => x.id.startsWith("master_bus"))?.id ?? "" } as PatchNode)
      : n,
  );
  let byId = new Map(nodes.map((n) => [n.id, n] as const));

  // 2. LFOs: drop ones aimed at missing nodes; switch to a parameter the target supports.
  nodes = nodes.filter((n) => {
    if (n.type !== "lfo") return true;
    const target = byId.get(n.targetNodeId);
    if (!target) {
      fixes.push(`Removed LFO '${n.id}': its target '${n.targetNodeId}' does not exist`);
      return false;
    }
    const supports: Record<string, NodeType[]> = {
      frequency: FREQ_PARAM_TYPES,
      gain: GAIN_PARAM_TYPES,
      detune: DETUNE_PARAM_TYPES,
    };
    if (supports[n.targetParam].includes(target.type)) return true;
    const alt = (["frequency", "gain", "detune"] as const).find((p) => supports[p].includes(target.type));
    if (!alt) {
      fixes.push(`Removed LFO '${n.id}': ${target.type} '${target.id}' has no modulatable parameter`);
      return false;
    }
    fixes.push(`LFO '${n.id}' now modulates '${alt}' (${target.type} has no '${n.targetParam}')`);
    (n as Extract<PatchNode, { type: "lfo" }>).targetParam = alt;
    return true;
  });
  byId = new Map(nodes.map((n) => [n.id, n] as const));

  // 3. Connections: drop edges that cannot exist, then reattach anything left unrouted.
  const seenEdges = new Set<string>();
  connections = connections.filter((c) => {
    const key = `${c.from}→${c.to}`;
    const from = byId.get(c.from);
    const to = c.to === "master" ? null : byId.get(c.to);
    let reason: string | null = null;
    if (seenEdges.has(key)) reason = "duplicate";
    else if (!from) reason = `unknown source '${c.from}'`;
    else if (from.type === "lfo") reason = "LFOs have no audio output";
    else if (c.to !== "master" && !to) reason = `unknown destination '${c.to}'`;
    else if (to && (SOURCE_NODE_TYPES.includes(to.type) || to.type === "lfo")) reason = `${to.type} takes no audio input`;
    else if (c.from === c.to) reason = "self-loop";
    seenEdges.add(key);
    if (reason && reason !== "duplicate") fixes.push(`Removed connection ${key} (${reason})`);
    return !reason;
  });

  const routeToMaster = () => {
    const adj = adjacency(connections);
    const bus = findMainBus(nodes, connections);
    for (const src of nodes.filter((n) => SOURCE_NODE_TYPES.includes(n.type))) {
      if (reachable(adj, src.id, "master")) continue;
      // Follow the source's chain to its dangling ends and attach those, so filters/FX are kept.
      const ends: string[] = [];
      const seen = new Set<string>();
      const stack = [src.id];
      while (stack.length) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const next = adj.get(id) ?? [];
        if (next.length === 0) ends.push(id);
        stack.push(...next);
      }
      for (const end of ends) {
        const useBus = bus && bus.id !== end && !reachable(adj, bus.id, end);
        const to = useBus ? bus.id : "master";
        connections.push({ from: end, to });
        adj.set(end, [...(adj.get(end) ?? []), to]);
        fixes.push(`Connected unrouted '${end}' to '${to}' so source '${src.id}' is heard`);
      }
    }
  };
  routeToMaster();

  // 4. Macros: map common param names to real ones, drop targets that cannot work.
  macros = macros
    .map((m) => {
      const targets: MacroTarget[] = [];
      for (const t of m.targets) {
        let node = byId.get(t.nodeId);
        if (!node && t.param.includes(".")) node = byId.get(t.param.slice(0, t.param.lastIndexOf(".")));
        if (!node) {
          fixes.push(`Macro '${m.label}': dropped target on unknown node '${t.nodeId}'`);
          continue;
        }
        const param = resolveParam(node, t.param);
        if (!param) {
          fixes.push(`Macro '${m.label}': dropped '${node.id}.${t.param}' (no such numeric parameter on ${node.type})`);
          continue;
        }
        if (param !== t.param || node.id !== t.nodeId) {
          fixes.push(`Macro '${m.label}': '${t.nodeId}.${t.param}' → '${node.id}.${param}'`);
        }
        targets.push({ ...t, nodeId: node.id, param });
      }
      return { ...m, targets };
    })
    .filter((m) => {
      if (m.targets.length) return true;
      fixes.push(`Removed macro '${m.label}' (no valid targets left)`);
      return false;
    });

  // 5. Contour bindings: retarget to the closest compatible node, or drop.
  const bus = findMainBus(nodes, connections);
  const tonal = [...nodes]
    .filter((n) => n.type === "oscillator" || n.type === "fm_operator")
    .sort((a, b) => sourceLevel(b) - sourceLevel(a));
  const pick = (source: ContourBinding["source"]): PatchNode | null => {
    if (source === "envelope") return bus ?? nodes.find((n) => n.type !== "lfo") ?? null;
    if (source === "pitch") {
      return (
        tonal[0] ??
        nodes.find((n) => n.type === "modal_resonator" || n.type === "sub_impact") ??
        nodes.find((n) => n.type === "biquad_filter") ??
        null
      );
    }
    const allowed = BINDING_TARGETS[source];
    return nodes.find((n) => allowed.includes(n.type)) ?? null;
  };
  const seenBindings = new Set<string>();
  bindings = bindings.flatMap((b) => {
    const node = byId.get(b.targetNodeId);
    const ok = node && (b.source === "envelope" ? node.type !== "lfo" : BINDING_TARGETS[b.source].includes(node.type));
    let target = ok ? node! : null;
    if (!target) {
      target = pick(b.source);
      const why = node ? `${node.type} '${node.id}' cannot take '${b.source}'` : `unknown node '${b.targetNodeId}'`;
      if (!target) {
        fixes.push(`Removed '${b.source}' binding: ${why} and no compatible node exists`);
        return [];
      }
      fixes.push(`Retargeted '${b.source}' binding to ${target.type} '${target.id}' (${why})`);
    }
    const key = `${b.source}:${target.id}`;
    if (seenBindings.has(key)) return [];
    seenBindings.add(key);
    return [{ ...b, targetNodeId: target.id }];
  });

  return {
    patch: { ...input, nodes, connections, macros, bindings },
    fixes,
  };
}

/** What the voice-follow pass needs to know about the imitation (numeric summary only). */
export interface VoiceSketchInfo {
  durationSec: number;
  voicedRatio: number;
  onsetsSec: number[];
}

const CONTINUOUS_SOURCES: NodeType[] = ["oscillator", "fm_operator", "noise"];
const EVENT_SOURCES: NodeType[] = ["modal_resonator", "sub_impact", "granular_burst"];
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** A fixed sweep wider than 3 semitones on a pitch-bound source overrides the voice's contour. */
const MAX_FIXED_SWEEP_OCT = 0.25;

/**
 * Voice-follow guarantee: "text for timbre, voice for shape". The LLM designs the
 * timbre; this deterministic pass makes sure the imitation actually drives timing:
 *  - the voice envelope is bound (to a shared gain_envelope bus, else to each sustained source),
 *  - sustained sources last as long as the imitation, so later syllables are not silent,
 *  - gain envelopes on that path stay open instead of closing before the imitation ends,
 *  - onsets retrigger percussive/grain sources when the imitation has a rhythm,
 *  - pitch follows the dominant tonal source when the imitation is voiced (and not when unvoiced),
 *  - the patch is long enough for the imitation plus tails.
 * Bindings the LLM already chose are kept. Every change is reported.
 */
export function ensureVoiceFollow(input: Patch, sketch: VoiceSketchInfo): AutoFixResult {
  const fixes: string[] = [];
  const nodes: PatchNode[] = input.nodes.map((n) => ({ ...n }) as PatchNode);
  let bindings: ContourBinding[] = input.bindings.map((b) => ({ ...b }));
  const adj = adjacency(input.connections);
  const dur = r3(Math.min(6, Math.max(0.05, sketch.durationSec)));
  const continuous = nodes.filter((n) => CONTINUOUS_SOURCES.includes(n.type));
  const events = nodes.filter((n) => EVENT_SOURCES.includes(n.type));

  let durationSec = input.durationSec;
  const minLen = r3(Math.min(6, dur + 0.3));
  if (durationSec < minLen) {
    fixes.push(`Voice follow: lengthened the patch from ${r3(durationSec)} s to ${minLen} s to cover the ${dur} s imitation`);
    durationSec = minLen;
  }

  // 1. Envelope
  if (!bindings.some((b) => b.source === "envelope") && continuous.length) {
    const shared = nodes.find(
      (n) => n.type === "gain_envelope" && continuous.every((s) => reachable(adj, s.id, n.id)),
    );
    if (shared) {
      bindings.push({ source: "envelope", targetNodeId: shared.id, depth: 1 });
      fixes.push(`Voice follow: bound the imitation's envelope to bus '${shared.id}'`);
    } else {
      for (const s of continuous) bindings.push({ source: "envelope", targetNodeId: s.id, depth: 1 });
      fixes.push(`Voice follow: bound the imitation's envelope to ${continuous.map((s) => `'${s.id}'`).join(", ")}`);
    }
  }

  // 2. Sustained sources that the voice envelope shapes must last as long as the imitation.
  const envTargets = bindings.filter((b) => b.source === "envelope" && b.depth >= 0.5).map((b) => b.targetNodeId);
  const followed = continuous.filter((s) => envTargets.some((t) => reachable(adj, s.id, t)));
  for (const s of followed) {
    const src = s as PatchNode & { startSec: number; durationSec: number };
    if (src.startSec < 0.15 && src.startSec + src.durationSec < dur * 0.95) {
      const next = r3(dur - src.startSec);
      fixes.push(`Voice follow: extended '${s.id}' from ${r3(src.durationSec)} s to ${next} s so the imitation can shape all of it`);
      src.durationSec = next;
    }
  }

  // 3. Gain envelopes on the voice path stay open until the imitation ends.
  for (const n of nodes) {
    if (n.type !== "gain_envelope") continue;
    const onPath = envTargets.includes(n.id) || followed.some((s) => reachable(adj, s.id, n.id));
    if (!onPath) continue;
    const openUntil = n.delaySec + n.attackSec + n.holdSec + (n.sustainLevel >= 0.6 ? n.decaySec + n.sustainSec : 0);
    if (openUntil >= dur * 0.9) continue;
    n.delaySec = Math.min(n.delaySec, 0.01);
    n.attackSec = Math.min(n.attackSec, 0.01);
    n.holdSec = r3(Math.max(n.holdSec, dur - n.attackSec));
    fixes.push(`Voice follow: held envelope '${n.id}' open for ${dur} s so it does not cut off later syllables`);
  }

  // 4. Onsets retrigger percussive and grain sources.
  if (sketch.onsetsSec.length >= 2 && !bindings.some((b) => b.source === "onsets") && events.length) {
    for (const ev of events) {
      bindings.push({ source: "onsets", targetNodeId: ev.id, depth: 1 });
      if (ev.type === "granular_burst") ev.densityCurve = "onsets";
    }
    fixes.push(
      `Voice follow: the imitation's ${sketch.onsetsSec.length} onsets now retrigger ${events.map((e) => `'${e.id}'`).join(", ")}`,
    );
  }

  // 5. Pitch: follow a voiced imitation; never follow an unvoiced one.
  if (sketch.voicedRatio >= 0.3 && !bindings.some((b) => b.source === "pitch")) {
    const tonal =
      continuous.filter((n) => n.type !== "noise").sort((a, b) => sourceLevel(b) - sourceLevel(a))[0] ??
      events.find((n) => n.type === "modal_resonator" || n.type === "sub_impact");
    if (tonal) {
      bindings.push({ source: "pitch", targetNodeId: tonal.id, depth: 1 });
      fixes.push(`Voice follow: '${tonal.id}' now follows the imitation's pitch shape (${Math.round(sketch.voicedRatio * 100)}% voiced)`);
    }
  } else if (sketch.voicedRatio < 0.25 && bindings.some((b) => b.source === "pitch")) {
    bindings = bindings.filter((b) => b.source !== "pitch");
    fixes.push(`Voice follow: removed pitch binding (imitation is only ${Math.round(sketch.voicedRatio * 100)}% voiced, so its pitch is unreliable)`);
  }

  // 6. A fixed pitch sweep on a voice-driven source fights the contour (live: a 1414→230 Hz ramp
  //    held pitch-shape r at 0.29–0.56 across 4 repairs). Keep the register, let the voice draw the shape.
  for (const b of bindings) {
    if (b.source !== "pitch") continue;
    const n = nodes.find((x) => x.id === b.targetNodeId);
    if (n?.type === "oscillator" && Math.abs(Math.log2(n.freqEnd / n.freqStart)) > MAX_FIXED_SWEEP_OCT) {
      const center = r3(Math.sqrt(n.freqStart * n.freqEnd));
      fixes.push(`Voice follow: flattened '${n.id}' sweep ${Math.round(n.freqStart)}→${Math.round(n.freqEnd)} Hz to ${Math.round(center)} Hz so the imitation's pitch shape leads`);
      n.freqStart = center;
      n.freqEnd = center;
    } else if (n?.type === "fm_operator" && Math.abs(Math.log2(n.carrierEndFreq / n.carrierFreq)) > MAX_FIXED_SWEEP_OCT) {
      const center = r3(Math.sqrt(n.carrierFreq * n.carrierEndFreq));
      fixes.push(`Voice follow: flattened '${n.id}' sweep ${Math.round(n.carrierFreq)}→${Math.round(n.carrierEndFreq)} Hz to ${Math.round(center)} Hz so the imitation's pitch shape leads`);
      n.carrierFreq = center;
      n.carrierEndFreq = center;
    }
  }

  return { patch: { ...input, durationSec, nodes, bindings }, fixes };
}
