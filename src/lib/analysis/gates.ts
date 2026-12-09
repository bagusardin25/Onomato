import type { NodeType, Patch, PatchNode, RuntimeSketch } from "@/lib/dsp/runtime";
import { LIMITS, SOURCE_NODE_TYPES, numericParams, type AcousticTarget } from "@/lib/schema/patch";
import { computeFeatures, lagAlignedPearson, pearson, type AcousticFeatures, HOP_SEC } from "./features";
import { yinTrack, smoothPitch } from "@/lib/vocal/yin";

export type GateId = "A" | "B" | "C" | "D";

export interface GateCheck {
  id: string;
  label: string;
  pass: boolean;
  measured: string;
  expected: string;
}

export interface GateResult {
  gate: GateId;
  title: string;
  pass: boolean;
  skipped: boolean;
  skipReason?: string;
  note?: string;
  checks: GateCheck[];
  diagnostics: string[];
}

export interface VerificationReport {
  pass: boolean;
  gates: GateResult[];
  features: AcousticFeatures | null;
  targetSource: "rule" | "llm" | "none";
  target: AcousticTarget | null;
  ruleId: string | null;
}

const fmt = (n: number, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : "—");

export const FREQ_PARAM_TYPES: NodeType[] = ["oscillator", "fm_operator", "sub_impact", "biquad_filter"];
export const GAIN_PARAM_TYPES: NodeType[] = [
  ...SOURCE_NODE_TYPES,
  "gain_envelope",
  "waveshaper",
  "delay",
  "reverb",
];
export const DETUNE_PARAM_TYPES: NodeType[] = [
  "oscillator",
  "fm_operator",
  "noise",
  "modal_resonator",
  "sub_impact",
  "biquad_filter",
];
export const BINDING_TARGETS: Record<string, NodeType[]> = {
  pitch: ["oscillator", "fm_operator", "modal_resonator", "sub_impact", "biquad_filter"],
  centroid: ["biquad_filter"],
  onsets: ["modal_resonator", "sub_impact", "granular_burst"],
};

/** Gate A — structure & safety (pre-render). */
export function gateA(patch: Patch, clamps: string[] = []): GateResult {
  const checks: GateCheck[] = [];
  const diagnostics: string[] = [];
  const ids = new Map<string, PatchNode>();
  const dup: string[] = [];
  for (const n of patch.nodes) {
    if (ids.has(n.id) || n.id === "master") dup.push(n.id);
    ids.set(n.id, n);
  }
  checks.push({
    id: "node_count",
    label: "Node count",
    pass: patch.nodes.length > 0 && patch.nodes.length <= LIMITS.maxNodes,
    measured: String(patch.nodes.length),
    expected: `1–${LIMITS.maxNodes}`,
  });
  checks.push({ id: "unique_ids", label: "Unique node IDs", pass: dup.length === 0, measured: dup.length ? `duplicate/reserved: ${dup.join(", ")}` : "ok", expected: "unique, not 'master'" });

  const badEdges: string[] = [];
  const adj = new Map<string, string[]>();
  for (const c of patch.connections) {
    const from = ids.get(c.from);
    const to = c.to === "master" ? null : ids.get(c.to);
    if (!from) badEdges.push(`${c.from}→${c.to}: unknown source node '${c.from}'`);
    else if (from.type === "lfo") badEdges.push(`${c.from}→${c.to}: LFOs modulate parameters via targetNodeId, they have no audio output`);
    else if (c.to !== "master" && !to) badEdges.push(`${c.from}→${c.to}: unknown destination '${c.to}'`);
    else if (to && (SOURCE_NODE_TYPES.includes(to.type) || to.type === "lfo")) badEdges.push(`${c.from}→${c.to}: '${c.to}' (${to.type}) cannot take audio input`);
    else {
      if (!adj.has(c.from)) adj.set(c.from, []);
      adj.get(c.from)!.push(c.to);
    }
  }
  checks.push({ id: "edges", label: "Valid connections", pass: badEdges.length === 0, measured: badEdges.length ? `${badEdges.length} invalid` : "ok", expected: "all edges valid" });
  diagnostics.push(...badEdges);

  // cycle detection
  const state = new Map<string, number>();
  let cycle: string | null = null;
  const visit = (id: string, path: string[]) => {
    if (cycle) return;
    state.set(id, 1);
    for (const nxt of adj.get(id) ?? []) {
      if (nxt === "master") continue;
      if (state.get(nxt) === 1) {
        cycle = [...path, id, nxt].join(" → ");
        return;
      }
      if (!state.get(nxt)) visit(nxt, [...path, id]);
    }
    state.set(id, 2);
  };
  for (const id of ids.keys()) if (!state.get(id)) visit(id, []);
  checks.push({ id: "acyclic", label: "No feedback cycles", pass: !cycle, measured: cycle ?? "none", expected: "acyclic (use the delay node's feedback instead)" });
  if (cycle) diagnostics.push(`Cycle detected: ${cycle}. Remove one edge; use a 'delay' node's feedback parameter for echoes.`);

  // every source reaches master
  const reaches = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    for (const nxt of adj.get(id) ?? []) if (nxt === "master" || reaches(nxt, seen)) return true;
    return false;
  };
  const orphans = patch.nodes.filter((n) => SOURCE_NODE_TYPES.includes(n.type) && !reaches(n.id)).map((n) => n.id);
  const anySource = patch.nodes.some((n) => SOURCE_NODE_TYPES.includes(n.type));
  checks.push({ id: "routing", label: "Every source reaches master", pass: anySource && orphans.length === 0, measured: !anySource ? "no sources" : orphans.length ? `orphaned: ${orphans.join(", ")}` : "ok", expected: "all sources routed" });
  if (orphans.length) diagnostics.push(`Sources not routed to 'master': ${orphans.join(", ")}. Add connections ending at "master".`);

  // LFOs, macros, bindings reference real things
  const refErrors: string[] = [];
  for (const n of patch.nodes) {
    if (n.type !== "lfo") continue;
    const t = ids.get(n.targetNodeId);
    const allowed = n.targetParam === "frequency" ? FREQ_PARAM_TYPES : n.targetParam === "gain" ? GAIN_PARAM_TYPES : DETUNE_PARAM_TYPES;
    if (!t) refErrors.push(`LFO '${n.id}' targets unknown node '${n.targetNodeId}'`);
    else if (!allowed.includes(t.type)) refErrors.push(`LFO '${n.id}' cannot modulate '${n.targetParam}' of ${t.type} '${t.id}'`);
  }
  for (const m of patch.macros) {
    for (const t of m.targets) {
      const node = ids.get(t.nodeId);
      if (!node) refErrors.push(`Macro '${m.label}' targets unknown node '${t.nodeId}'`);
      else if (!numericParams(node.type).includes(t.param)) refErrors.push(`Macro '${m.label}' targets non-numeric or unknown param '${t.nodeId}.${t.param}'`);
    }
  }
  for (const b of patch.bindings) {
    const node = ids.get(b.targetNodeId);
    if (!node) refErrors.push(`Contour binding '${b.source}' targets unknown node '${b.targetNodeId}'`);
    else if (b.source !== "envelope" && !BINDING_TARGETS[b.source].includes(node.type)) refErrors.push(`Contour '${b.source}' cannot drive ${node.type} '${node.id}' (allowed: ${BINDING_TARGETS[b.source].join(", ")})`);
    else if (b.source === "envelope" && node.type === "lfo") refErrors.push(`Contour 'envelope' cannot target LFO '${node.id}'`);
  }
  checks.push({ id: "references", label: "LFO / macro / contour references", pass: refErrors.length === 0, measured: refErrors.length ? `${refErrors.length} invalid` : "ok", expected: "all references valid" });
  diagnostics.push(...refErrors);

  if (clamps.length) {
    diagnostics.push(`Clamped to safe bounds: ${clamps.slice(0, 6).join("; ")}${clamps.length > 6 ? "…" : ""}`);
  }
  return {
    gate: "A",
    title: "Structure & safety",
    pass: checks.every((c) => c.pass),
    skipped: false,
    checks,
    diagnostics,
  };
}

/** Describe source → processing chains, flagging filters that block a source's energy. */
function routingHints(patch: Patch): string[] {
  const byId = new Map(patch.nodes.map((n) => [n.id, n] as const));
  const out = new Map<string, string[]>();
  for (const c of patch.connections) {
    if (!out.has(c.from)) out.set(c.from, []);
    out.get(c.from)!.push(c.to);
  }
  const hints: string[] = [];
  const mainFreq = (n: PatchNode): number | null => {
    switch (n.type) {
      case "oscillator": return Math.min(n.freqStart, n.freqEnd);
      case "fm_operator": return n.carrierFreq;
      case "modal_resonator": return n.baseFreq;
      case "sub_impact": return n.endFreq;
      case "granular_burst": return n.sourceType === "sine" ? n.freqMin : null;
      default: return null;
    }
  };
  for (const src of patch.nodes) {
    if (!SOURCE_NODE_TYPES.includes(src.type)) continue;
    const f = mainFreq(src);
    const lvl = "level" in src ? src.level : 1;
    if (lvl < 0.02) hints.push(`Source '${src.id}' has level ${fmt(lvl, 3)} (nearly muted).`);
    const stack = [src.id];
    const seen = new Set<string>();
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const nxt of out.get(id) ?? []) {
        const node = byId.get(nxt);
        if (!node) continue;
        if (node.type === "biquad_filter" && f) {
          const cutoff = Math.min(node.freqStart, node.freqEnd);
          const cutoffHi = Math.max(node.freqStart, node.freqEnd);
          if ((node.filterType === "bandpass" && (f < cutoff / 4 || f > cutoffHi * 4)) ||
              (node.filterType === "highpass" && f < cutoff / 4) ||
              (node.filterType === "lowpass" && f > cutoffHi * 4)) {
            hints.push(`Node '${node.id}' (${node.filterType} @ ${Math.round(cutoff)} Hz, Q=${fmt(node.q)}) is filtering '${src.id}' (${src.type} @ ${Math.round(f)} Hz), likely attenuating it heavily. Fix: move the filter frequency toward ${Math.round(f)} Hz or change the filter type.`);
          }
        }
        if (node.type === "gain_envelope" && node.peakGain < 0.05) hints.push(`Envelope '${node.id}' has peakGain ${fmt(node.peakGain, 3)}.`);
        stack.push(nxt);
      }
    }
  }
  return hints;
}

/** Gate B — audibility & headroom (post-render, raw PCM). */
export function gateB(patch: Patch, f: AcousticFeatures, opts: { quiet: boolean; loop: boolean }): GateResult {
  const minPeak = opts.quiet ? -46 : -38;
  const loop = opts.loop || patch.loop;
  const checks: GateCheck[] = [
    { id: "silence", label: "Not silent", pass: f.peakDbfs >= minPeak, measured: `${fmt(f.peakDbfs)} dBFS peak`, expected: `≥ ${minPeak} dBFS` },
    { id: "clipping", label: "No hard clipping", pass: f.peakDbfs <= -0.15 && f.clippedRatio < 0.002, measured: `${fmt(f.peakDbfs)} dBFS, ${fmt(f.clippedRatio * 100, 2)}% clipped`, expected: "≤ -0.15 dBFS and < 0.2% clipped" },
    { id: "dc", label: "No DC offset", pass: Math.abs(f.dcOffset) < 0.02, measured: fmt(f.dcOffset, 4), expected: "|mean| < 0.02" },
    { id: "click", label: "Clean ending (no click)", pass: loop || f.tailDropDb >= 12, measured: loop ? "skipped (loop/drone)" : `tail ${fmt(f.tailDropDb)} dB below active RMS`, expected: "≥ 12 dB drop in last 15 ms" },
  ];
  const diagnostics: string[] = [];
  if (!checks[0].pass) diagnostics.push(`Gate B FAIL: Peak = ${fmt(f.peakDbfs)} dBFS (effectively silent).`, ...routingHints(patch));
  if (!checks[1].pass) {
    const levels = patch.nodes.filter((n) => "level" in n).map((n) => `${n.id}=${fmt((n as { level: number }).level, 2)}`);
    diagnostics.push(`Gate B FAIL: clipping (peak ${fmt(f.peakDbfs)} dBFS, ${fmt(f.clippedRatio * 100, 2)}% samples at full scale). Source levels: ${levels.join(", ")}. Fix: lower source levels / envelope peakGain, or reduce waveshaper drive.`);
  }
  if (!checks[2].pass) diagnostics.push(`Gate B FAIL: DC offset ${fmt(f.dcOffset, 4)}. Fix: add a highpass at ~30 Hz before master or remove asymmetric waveshaping.`);
  if (!checks[3].pass) {
    const rev = patch.nodes.find((n) => n.type === "reverb") as Extract<PatchNode, { type: "reverb" }> | undefined;
    diagnostics.push(`Gate B FAIL: abrupt ending, last 15 ms only ${fmt(f.tailDropDb)} dB below active RMS (render is ${fmt(patch.durationSec, 2)} s).${rev ? ` Reverb '${rev.id}' decay ${fmt(rev.decaySec, 2)} s may exceed the remaining time.` : ""} Fix: increase durationSec, shorten release/decay, or end sources earlier.`);
  }
  return { gate: "B", title: "Audibility & headroom", pass: checks.every((c) => c.pass), skipped: false, checks, diagnostics };
}

/** Gate C — spectral & temporal intent vs. target profile. */
/** When the patch latest-ending source stops, in seconds (modal modes ring for their longest decay). */
function latestSourceEnd(patch: Patch): { id: string; end: number } | null {
  let best: { id: string; end: number } | null = null;
  for (const n of patch.nodes) {
    let end: number | null = null;
    if (n.type === "modal_resonator") end = n.startSec + Math.max(0, ...n.decays);
    else if (n.type === "granular_burst") end = n.startSec + n.spreadSec + n.grainDurationSec;
    else if ("durationSec" in n && "startSec" in n) end = n.startSec + n.durationSec;
    if (end !== null && (!best || end > best.end)) best = { id: n.id, end };
  }
  return best;
}

export interface GateCOptions {
  /** A vocal sketch drives timing: attack/duration become informational and Gate D checks timing against the voice. */
  voiceTiming?: boolean;
  /** Lets duration diagnostics point at sources that stop too early. */
  patch?: Patch;
}

export function gateC(
  f: AcousticFeatures,
  target: AcousticTarget | null,
  source: "rule" | "llm" | "none",
  opts: GateCOptions = {},
): GateResult {
  if (!target) {
    return { gate: "C", title: "Spectral & temporal intent", pass: true, skipped: true, skipReason: "No intent rule matched and no target declared.", checks: [], diagnostics: [] };
  }
  const [dmin, dmax] = target.durationRangeSec;
  const attackMs = f.attackSec * 1000;
  // A sequence of hits is transient if its first hit is (the loudest hit may come later).
  const hitMs = Math.min(attackMs, (f.firstEventAttackSec ?? f.attackSec) * 1000);
  const attackOk =
    target.attackClass === "transient" ? hitMs < 50 : target.attackClass === "medium" ? attackMs >= 20 && attackMs <= 320 : attackMs > 180;
  const { low, mid, high } = f.bands;
  const c = f.centroidHz;
  const spectralOk =
    target.spectralClass === "sub_dark" ? c < 900 || low > 0.5
    : target.spectralClass === "mid" ? c >= 300 && c <= 4000
    : target.spectralClass === "bright" ? c > 1600 || high > 0.3
    : low >= 0.05 && mid >= 0.15 && high >= 0.05;
  const characterOk =
    target.characterClass === "tonal" ? f.flatness < 0.3
    : target.characterClass === "noisy" ? f.flatness > 0.12 || f.zcrHz > 3000
    : target.characterClass === "percussive" ? hitMs < 60 && f.activeDurationSec < Math.max(1.6, dmax * 1.2)
    : true;
  const durOk = f.activeDurationSec >= dmin * 0.8 && f.activeDurationSec <= dmax * 1.2;
  const voice = Boolean(opts.voiceTiming);
  const byVoice = "set by your vocal sketch (checked in Gate D)";
  const checks: GateCheck[] = [
    { id: "duration", label: voice ? "Active duration (from voice)" : "Active duration", pass: voice || durOk, measured: `${fmt(f.activeDurationSec, 2)} s`, expected: voice ? byVoice : `${dmin}–${dmax} s (±20%)` },
    { id: "attack", label: voice ? "Attack (from voice)" : `Attack (${target.attackClass})`, pass: voice || attackOk, measured: target.attackClass === "transient" && hitMs < attackMs ? `${fmt(hitMs, 0)} ms (first hit; ${fmt(attackMs, 0)} ms to the loudest)` : `${fmt(attackMs, 0)} ms`, expected: voice ? byVoice : target.attackClass === "transient" ? "< 50 ms" : target.attackClass === "medium" ? "20–320 ms" : "> 180 ms" },
    { id: "spectral", label: `Spectrum (${target.spectralClass})`, pass: spectralOk, measured: `centroid ${Math.round(c)} Hz · L/M/H ${fmt(low * 100, 0)}/${fmt(mid * 100, 0)}/${fmt(high * 100, 0)}%`, expected: target.spectralClass },
    { id: "character", label: `Character (${target.characterClass})`, pass: characterOk || (voice && target.characterClass === "percussive"), measured: `flatness ${fmt(f.flatness, 2)} · ZCR ${Math.round(f.zcrHz)} Hz`, expected: target.characterClass },
  ];
  const diagnostics: string[] = [];
  if (!durOk && !voice) {
    const aim = (dmin + dmax) / 2;
    const tooShort = f.activeDurationSec < dmin;
    let fix = tooShort ? "lengthen envelopes/decays or durationSec" : "shorten decays/release or reverb tails";
    const last = opts.patch ? latestSourceEnd(opts.patch) : null;
    if (tooShort && opts.patch && opts.patch.durationSec < dmin) {
      fix = `the render is only ${fmt(opts.patch.durationSec, 2)} s long: raise patch durationSec to about ${fmt(Math.min(6, aim + 0.4), 2)} s and lengthen the sources to match`;
    } else if (tooShort && last && last.end < dmin * 0.9) {
      fix = `the sources stop early (the longest, '${last.id}', ends at ${fmt(last.end, 2)} s), so envelopes alone cannot lengthen the sound: raise the sources' durationSec (or decays) to about ${fmt(aim, 2)} s`;
    }
    diagnostics.push(`Gate C FAIL: active duration ${fmt(f.activeDurationSec, 2)} s vs target ${dmin}–${dmax} s. Fix: ${fix}; aim for about ${fmt(aim, 2)} s of audible sound (counted until it falls 40 dB below peak).`);
  }
  if (!attackOk && !voice) {
    const fix =
      target.attackClass === "transient"
        ? "use attackSec ≤ 0.005 and a sharp source (sub_impact/strike)"
        : target.attackClass === "medium"
          ? attackMs > 320
            ? "shorten attackSec to about 0.08–0.15 s (passes at 20–320 ms)"
            : "lengthen attackSec to about 0.08–0.15 s (passes at 20–320 ms) and avoid an instant click/strike at the start"
          : "lengthen attackSec to about 0.3–0.6 s (passes above 180 ms)";
    diagnostics.push(`Gate C FAIL: attack ${fmt(attackMs, 0)} ms but target is '${target.attackClass}'. Fix: ${fix}.`);
  }
  if (!spectralOk) {
    const pct = (x: number) => `${fmt(x * 100, 0)}%`;
    let fix: string;
    if (target.spectralClass === "broadband") {
      const missing = [
        low < 0.05 ? `low (<250 Hz) is ${pct(low)}, needs ≥5%` : null,
        mid < 0.15 ? `mid (250–2500 Hz) is ${pct(mid)}, needs ≥15%` : null,
        high < 0.05 ? `high (>2500 Hz) is ${pct(high)}, needs ≥5%` : null,
      ].filter(Boolean);
      fix = `broadband needs energy in all three bands; ${missing.join("; ")}. ADD a layer in the missing band(s) (e.g. pink noise bed, sub_impact for lows, highpassed noise/grains for highs) and keep the bands that already pass`;
    } else if (target.spectralClass === "sub_dark") {
      fix = "needs centroid < 900 Hz or > 50% energy below 250 Hz: lower filter cutoffs, use brown noise / sub_impact, cut bright layers";
    } else if (target.spectralClass === "bright") {
      fix = "needs centroid > 1600 Hz or > 30% energy above 2500 Hz: raise filter cutoffs or source frequencies, reduce low layers";
    } else {
      fix = c < 300
        ? "needs centroid 300–4000 Hz: raise low sources into the mids (about 500–2000 Hz)"
        : "needs centroid 300–4000 Hz: lower bright layers or filter cutoffs to about 1–3 kHz";
    }
    diagnostics.push(`Gate C FAIL: spectral centroid ${Math.round(c)} Hz (L/M/H ${pct(low)}/${pct(mid)}/${pct(high)}) vs target '${target.spectralClass}'. Fix: ${fix}.`);
  }
  if (!characterOk && !(voice && target.characterClass === "percussive")) diagnostics.push(`Gate C FAIL: flatness ${fmt(f.flatness, 2)} vs target character '${target.characterClass}'. Fix: ${target.characterClass === "tonal" ? "reduce noise sources, add tonal partials" : target.characterClass === "noisy" ? "add/raise noise sources" : "use a short transient with fast decay"}.`);
  return {
    gate: "C",
    title: source === "llm" ? "Spectral & temporal intent (LLM-declared target)" : "Spectral & temporal intent",
    pass: checks.every((ch) => ch.pass),
    skipped: false,
    note: voice ? "Timing (attack, duration) comes from your vocal sketch and is checked against it in Gate D; this gate checks timbre." : undefined,
    checks,
    diagnostics,
  };
}

/** True when a patch uses wet reverb or delay that would blur dry contour matching. */
export function hasSpatialFx(patch: Patch): boolean {
  return patch.nodes.some((n) => (n.type === "reverb" || n.type === "delay") && n.wetMix > 0.001);
}

/** Return a dry copy of a patch (reverb & delay wetMix set to 0) for Gate D pre-FX comparison. */
export function toDryPatch(patch: Patch): Patch {
  return {
    ...patch,
    nodes: patch.nodes.map((n) =>
      n.type === "reverb" || n.type === "delay" ? { ...n, wetMix: 0 } : n,
    ),
  };
}

export interface GateDOptions {
  dryFeatures?: AcousticFeatures;
  dryChannels?: Float32Array[];
  usedDryPass?: boolean;
}

/** Gate D — contour match vs the user's own vocal imitation. */
export function gateD(
  patch: Patch,
  f: AcousticFeatures,
  channels: Float32Array[],
  opts: GateDOptions = {},
): GateResult {
  const sketch: RuntimeSketch | null = patch.sketch;
  if (!sketch) {
    return { gate: "D", title: "Contour match (vocal sketch)", pass: true, skipped: true, skipReason: "No vocal sketch for this patch.", checks: [], diagnostics: [] };
  }
  const evalFeatures = opts.dryFeatures ?? f;
  const evalChannels = opts.dryChannels ?? channels;
  const note = opts.usedDryPass
    ? "Gate D evaluated on dry/pre-FX pass (reverb/delay bypassed for contour match)"
    : undefined;

  const checks: GateCheck[] = [];
  const diagnostics: string[] = [];
  const frames = Math.min(evalFeatures.envelopeDb.length, Math.max(1, Math.round(sketch.durationSec / HOP_SEC)));
  const sketchHop = sketch.hopSec > 0 ? sketch.hopSec : HOP_SEC;
  const sampleAt = <T,>(arr: T[], i: number): T | undefined => {
    if (!arr.length) return undefined;
    const idx = Math.min(arr.length - 1, Math.floor((i * HOP_SEC) / sketchHop));
    return arr[idx];
  };
  const outMax = Math.max(...evalFeatures.envelopeDb);
  const outEnv = evalFeatures.envelopeDb.slice(0, frames).map((v) => Math.max(v - outMax, -60));
  const inEnv: number[] = [];
  for (let i = 0; i < frames; i++) {
    const v = sampleAt(sketch.envelope, i) ?? 0;
    inEnv.push(Math.max(v > 0 ? 20 * Math.log10(v) : -60, -60));
  }
  const sortedIn = [...inEnv].sort((a, b) => a - b);
  const inDynRangeDb =
    sortedIn.length >= 4
      ? sortedIn[Math.floor(sortedIn.length * 0.95)] - sortedIn[Math.floor(sortedIn.length * 0.1)]
      : 0;
  const snrOk = inDynRangeDb >= 14;
  checks.push({
    id: "sketch_snr",
    label: "Imitation contour clarity (SNR)",
    pass: snrOk,
    measured: `${fmt(inDynRangeDb, 1)} dB dynamic range`,
    expected: "≥ 14 dB above noise floor",
  });
  if (!snrOk) {
    diagnostics.push(
      `Gate D FAIL: vocal imitation has only ${fmt(inDynRangeDb, 1)} dB envelope dynamic range (noisy room or whispered input). Contour extraction is unreliable; re-record closer to the mic or generate in text-only mode.`,
    );
  }

  const { r, lagFrames } = lagAlignedPearson(inEnv, outEnv, 5);
  const lagMs = Math.round(lagFrames * HOP_SEC * 1000);
  const lagTag = lagMs === 0 ? "0 ms lag" : `${lagMs > 0 ? "+" : ""}${lagMs} ms lag`;
  checks.push({
    id: "envelope",
    label: "Envelope follows imitation",
    pass: r >= 0.75,
    measured: `r = ${fmt(r, 2)} (${lagTag})`,
    expected: "r ≥ 0.75 (±50 ms lag)",
  });
  if (r < 0.75) {
    const bound = patch.bindings.some((b) => b.source === "envelope");
    diagnostics.push(`Gate D FAIL: envelope correlation r=${fmt(r, 2)} at ${lagTag} (need ≥ 0.75). ${bound ? "Raise the envelope binding depth or remove fixed envelopes that fight it." : "No 'envelope' contour is bound: bind 'envelope' to the node feeding master."}`);
  }

  const inOn = sketch.onsetsSec;
  const outOn = evalFeatures.onsetsSec.filter((t) => t <= sketch.durationSec + 0.1);
  if (inOn.length) {
    const errs = inOn.map((t) => Math.min(...outOn.map((o) => Math.abs(o - t)), 9));
    errs.sort((a, b) => a - b);
    const medErr = errs[Math.floor(errs.length / 2)];
    const countOk = Math.abs(outOn.length - inOn.length) <= 1;
    const timeOk = medErr <= 0.03;
    checks.push({ id: "rhythm", label: "Rhythm (onsets)", pass: countOk && timeOk, measured: `${outOn.length} vs ${inOn.length} onsets · median error ${outOn.length ? Math.round(medErr * 1000) + " ms" : "—"}`, expected: "count ±1 · ≤ 30 ms" });
    if (!(countOk && timeOk)) {
      const onsetBound = patch.bindings.filter((b) => b.source === "onsets").map((b) => b.targetNodeId);
      diagnostics.push(`Gate D FAIL: ${outOn.length} onsets in output vs ${inOn.length} in imitation (at ${inOn.map((t) => fmt(t, 2)).join(", ")} s). ${onsetBound.length ? `Onsets drive ${onsetBound.join(", ")}; make those nodes short percussive hits (decay < gap between onsets).` : "No 'onsets' contour is bound: bind 'onsets' to a sub_impact / modal_resonator, or set a granular_burst densityCurve to 'onsets'."}`);
    }
  } else {
    checks.push({ id: "rhythm", label: "Rhythm (onsets)", pass: true, measured: "imitation has no clear onsets", expected: "skipped" });
  }

  const voiced = sketch.pitchCents.filter((c) => c !== null).length / Math.max(1, sketch.pitchCents.length);
  const pitchBound = patch.bindings.some((b) => b.source === "pitch");
  if (voiced >= 0.3 && pitchBound) {
    const x = evalChannels.length > 1 ? evalChannels[0].map((v, i) => (v + evalChannels[1][i]) / 2) : evalChannels[0];
    const track = smoothPitch(yinTrack(x, evalFeatures.sampleRate, { minHz: 50, maxHz: 5000, threshold: 0.2 }).f0);
    const outCents: number[] = [];
    const inCents: number[] = [];
    const voicedOut = track.filter((v): v is number => v !== null);
    const med = voicedOut.length ? [...voicedOut].sort((a, b) => a - b)[Math.floor(voicedOut.length / 2)] : 0;
    for (let i = 0; i < frames; i++) {
      const outIdx = i + lagFrames;
      if (outIdx < 0 || outIdx >= track.length) continue;
      const a = sampleAt(sketch.pitchCents, i) ?? null;
      const b = track[outIdx];
      if (a !== null && a !== undefined && b && med) {
        inCents.push(a);
        outCents.push(1200 * Math.log2(b / med));
      }
    }
    if (inCents.length >= 8) {
      const pr = pearson(inCents, outCents);
      checks.push({ id: "pitch", label: "Pitch shape follows imitation", pass: pr >= 0.7, measured: `r = ${fmt(pr, 2)} over ${inCents.length} frames`, expected: "r ≥ 0.7" });
      if (pr < 0.7) diagnostics.push(`Gate D FAIL: pitch-shape correlation r=${fmt(pr, 2)}. Fix: make sure the pitch-bound node is the dominant tonal source, raise binding depth, and avoid fixed pitch ramps that fight the contour.`);
    } else {
      checks.push({
        id: "pitch",
        label: "Pitch shape follows imitation",
        pass: false,
        measured: `only ${inCents.length} pitch-trackable frames (need ≥ 8)`,
        expected: "r ≥ 0.7 over ≥ 8 voiced frames",
      });
      diagnostics.push(`Gate D FAIL: only ${inCents.length} pitch-trackable frames in output despite voiced imitation (${Math.round(voiced * 100)}% voiced) and pitch binding. Fix: make the pitch-bound node a clear dominant tonal source (not masked by unvoiced noise or strong inharmonic sidebands).`);
    }
  } else {
    checks.push({ id: "pitch", label: "Pitch shape follows imitation", pass: true, measured: voiced < 0.3 ? `imitation mostly unvoiced (${Math.round(voiced * 100)}%)` : "no pitch binding", expected: "skipped" });
  }
  return { gate: "D", title: "Contour match (vocal sketch)", pass: checks.every((c) => c.pass), skipped: false, note, checks, diagnostics };
}

/** Run Gates B, C, D on a render. Gate A is run before rendering. */
export function verifyRender(
  patch: Patch,
  channels: Float32Array[],
  sampleRate: number,
  ctx: {
    gateA: GateResult;
    target: AcousticTarget | null;
    targetSource: "rule" | "llm" | "none";
    ruleId: string | null;
    quiet: boolean;
    loop: boolean;
    dryChannels?: Float32Array[];
  },
): VerificationReport {
  const features = computeFeatures(channels, sampleRate);
  const dryOpts: GateDOptions =
    ctx.dryChannels && patch.sketch
      ? { dryFeatures: computeFeatures(ctx.dryChannels, sampleRate), dryChannels: ctx.dryChannels, usedDryPass: true }
      : {};
  const gates = [
    ctx.gateA,
    gateB(patch, features, { quiet: ctx.quiet, loop: ctx.loop }),
    gateC(features, ctx.target, ctx.targetSource, { voiceTiming: Boolean(patch.sketch), patch }),
    gateD(patch, features, channels, dryOpts),
  ];
  return {
    pass: gates.every((g) => g.pass),
    gates,
    features,
    targetSource: ctx.targetSource,
    target: ctx.target,
    ruleId: ctx.ruleId,
  };
}

/** Collect diagnostics of failing gates into one repair brief. */
export function repairBrief(report: VerificationReport): string[] {
  return report.gates.filter((g) => !g.pass).flatMap((g) => g.diagnostics.length ? g.diagnostics : g.checks.filter((c) => !c.pass).map((c) => `Gate ${g.gate} FAIL: ${c.label}: measured ${c.measured}, expected ${c.expected}`));
}
