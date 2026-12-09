import type { GateResult } from "@/lib/analysis/gates";
import { runSynthesisLoop, type ProviderChoice } from "@/lib/pipeline/loop";
import { verifyPatch } from "@/lib/pipeline/verify";
import {
  getCase,
  getSketchFixture,
  resolveCasePatch,
  type SketchId,
} from "@/lib/presets/catalog";

export interface GateDMetrics {
  gateDPass: boolean;
  usedDryPass: boolean;
  snrDb: number | null;
  envelopeR: number | null;
  envelopeLagMs: number | null;
  onsetsOut: number | null;
  onsetsIn: number | null;
  onsetMedianErrMs: number | null;
  pitchR: number | null;
  pitchFrames: number | null;
  pitchSkipped: boolean;
}

export interface BaselinePairResult {
  id: string;
  sketchId: SketchId;
  sketchSource: "synthetic-stand-in" | "recorded";
  prompt: string;
  textOnly: GateDMetrics & { ok: boolean; error?: string; latencyMs?: number; iterations?: number };
  withVocal: GateDMetrics & { ok: boolean; error?: string; latencyMs?: number; iterations?: number };
  deltas: {
    envelopeR: number | null;
    onsetMedianErrMs: number | null;
    pitchR: number | null;
  };
}

export interface BaselineRunResult {
  schemaVersion: "1.0";
  mode: "llm-live" | "preset-offline";
  timestampIso: string;
  modelId: string;
  provider: string;
  pairs: BaselinePairResult[];
}

export const BASELINE_SPECS: {
  id: string;
  sketchId: SketchId;
  prompt: string;
  textPresetId: string;
  vocalPresetId: string;
}[] = [
  {
    id: "pew-laser",
    sketchId: "pew",
    prompt: "Laser ricochet in a wet cave",
    textPresetId: "laser-cave",
    vocalPresetId: "vocal-pew",
  },
  {
    id: "beatbox-rain",
    sketchId: "beatbox",
    prompt: "Rain on a tin roof",
    textPresetId: "rain-tin",
    vocalPresetId: "vocal-beatbox-rain",
  },
];

/** Parse structured numeric Gate D metrics cleanly from Gate D checks. */
export function extractGateDMetrics(gateD: GateResult | undefined): GateDMetrics {
  if (!gateD || gateD.skipped) {
    return {
      gateDPass: false,
      usedDryPass: false,
      snrDb: null,
      envelopeR: null,
      envelopeLagMs: null,
      onsetsOut: null,
      onsetsIn: null,
      onsetMedianErrMs: null,
      pitchR: null,
      pitchFrames: null,
      pitchSkipped: true,
    };
  }

  const byId = new Map(gateD.checks.map((c) => [c.id, c]));

  const snrMatch = byId.get("sketch_snr")?.measured.match(/(-?\d+(?:\.\d+)?)\s*dB/);
  const envMatch = byId
    .get("envelope")
    ?.measured.match(/r\s*=\s*(-?\d+(?:\.\d+)?)\s*\(([+-]?\d+)\s*ms lag\)/);
  const rhythmMatch = byId
    .get("rhythm")
    ?.measured.match(/(\d+)\s*vs\s*(\d+)\s*onsets.*?(?:(\d+)\s*ms|—)/);
  const pitchCheck = byId.get("pitch");
  const pitchMatch = pitchCheck?.measured.match(/r\s*=\s*(-?\d+(?:\.\d+)?)\s*over\s*(\d+)\s*frames/);

  return {
    gateDPass: gateD.pass,
    usedDryPass: Boolean(gateD.note?.includes("dry/pre-FX")),
    snrDb: snrMatch ? Number(snrMatch[1]) : null,
    envelopeR: envMatch ? Number(envMatch[1]) : null,
    envelopeLagMs: envMatch ? Number(envMatch[2]) : null,
    onsetsOut: rhythmMatch ? Number(rhythmMatch[1]) : null,
    onsetsIn: rhythmMatch ? Number(rhythmMatch[2]) : null,
    onsetMedianErrMs: rhythmMatch && rhythmMatch[3] !== undefined ? Number(rhythmMatch[3]) : null,
    pitchR: pitchMatch ? Number(pitchMatch[1]) : null,
    pitchFrames: pitchMatch ? Number(pitchMatch[2]) : null,
    pitchSkipped: pitchCheck?.expected === "skipped",
  };
}

function diffNum(a: number | null, b: number | null, digits = 2): number | null {
  if (a === null || b === null) return null;
  return Number((b - a).toFixed(digits));
}

/**
 * Zero-key preset baseline: compares hand-authored text-only presets against
 * vocal-sketch-bound presets measured on the exact same vocal imitation contours.
 */
export async function runOfflinePresetBaseline(): Promise<BaselineRunResult> {
  const pairs: BaselinePairResult[] = [];

  for (const spec of BASELINE_SPECS) {
    const fx = getSketchFixture(spec.sketchId);
    const textCase = getCase(spec.textPresetId)!;
    const vocalCase = getCase(spec.vocalPresetId)!;

    // Evaluate the text-only patch directly against the target vocal contour (no bindings!)
    const textEval = await verifyPatch(
      { ...textCase.patch, sketch: fx.runtimeSketch },
      { prompt: spec.prompt },
    );
    const vocalEval = await verifyPatch(resolveCasePatch(vocalCase), {
      prompt: spec.prompt,
    });

    const textM = extractGateDMetrics(textEval.report.gates.find((g) => g.gate === "D"));
    const vocalM = extractGateDMetrics(vocalEval.report.gates.find((g) => g.gate === "D"));

    pairs.push({
      id: spec.id,
      sketchId: spec.sketchId,
      sketchSource: fx.source,
      prompt: spec.prompt,
      textOnly: { ...textM, ok: true },
      withVocal: { ...vocalM, ok: true },
      deltas: {
        envelopeR: diffNum(textM.envelopeR, vocalM.envelopeR, 2),
        onsetMedianErrMs: diffNum(textM.onsetMedianErrMs, vocalM.onsetMedianErrMs, 0),
        pitchR: diffNum(textM.pitchR, vocalM.pitchR, 2),
      },
    });
  }

  return {
    schemaVersion: "1.0",
    mode: "preset-offline",
    timestampIso: new Date().toISOString(),
    modelId: "hand-authored-presets",
    provider: "local",
    pairs,
  };
}

/**
 * Live §6F baseline: for each vocal imitation, generates twice via LLM
 * (text-only vs. text + vocal sketch) and compares Gate D contour metrics on both.
 */
export async function runLiveVocalBaseline(opts: {
  provider?: ProviderChoice;
  byokKey?: string;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  onStep?: (msg: string) => void;
}): Promise<BaselineRunResult> {
  const pairs: BaselinePairResult[] = [];
  let modelId = "unknown";
  let provider: string = opts.provider ?? "auto";

  for (const spec of BASELINE_SPECS) {
    if (opts.signal?.aborted) break;
    const fx = getSketchFixture(spec.sketchId);

    opts.onStep?.(`[${spec.id}] Condition A: generating text-only ("${spec.prompt}")…`);
    const textRun = await runSynthesisLoop({
      prompt: spec.prompt,
      sketch: null,
      runtimeSketch: null,
      provider: opts.provider,
      byokKey: opts.byokKey,
      maxRepairs: 3,
      signal: opts.signal,
      fetchFn: opts.fetchFn,
    });

    let textOnlyMetrics: BaselinePairResult["textOnly"];
    if (!textRun.ok) {
      textOnlyMetrics = {
        ...extractGateDMetrics(undefined),
        ok: false,
        error: `${textRun.code}: ${textRun.error}`,
      };
      if (textRun.code === "NO_API_KEY" || textRun.code === "ABORTED") {
        pairs.push({
          id: spec.id,
          sketchId: spec.sketchId,
          sketchSource: fx.source,
          prompt: spec.prompt,
          textOnly: textOnlyMetrics,
          withVocal: { ...extractGateDMetrics(undefined), ok: false, error: textRun.error },
          deltas: { envelopeR: null, onsetMedianErrMs: null, pitchR: null },
        });
        break;
      }
    } else {
      modelId = textRun.modelId;
      provider = textRun.provider;
      // Measure how well the text-only synthesis matches the vocal imitation (Gate D)
      const measured = await verifyPatch(
        { ...textRun.patch, sketch: fx.runtimeSketch },
        { prompt: spec.prompt, declaredTarget: textRun.acousticTarget },
      );
      textOnlyMetrics = {
        ...extractGateDMetrics(measured.report.gates.find((g) => g.gate === "D")),
        ok: true,
        latencyMs: textRun.totalLatencyMs,
        iterations: textRun.trace.length,
      };
    }

    opts.onStep?.(`[${spec.id}] Condition B: generating text + vocal sketch ("${spec.prompt}")…`);
    const vocalRun = await runSynthesisLoop({
      prompt: spec.prompt,
      sketch: fx.sketch,
      runtimeSketch: fx.runtimeSketch,
      provider: opts.provider,
      byokKey: opts.byokKey,
      maxRepairs: 3,
      signal: opts.signal,
      fetchFn: opts.fetchFn,
    });

    let withVocalMetrics: BaselinePairResult["withVocal"];
    if (!vocalRun.ok) {
      withVocalMetrics = {
        ...extractGateDMetrics(undefined),
        ok: false,
        error: `${vocalRun.code}: ${vocalRun.error}`,
      };
    } else {
      modelId = vocalRun.modelId;
      provider = vocalRun.provider;
      withVocalMetrics = {
        ...extractGateDMetrics(vocalRun.verifyResult.report.gates.find((g) => g.gate === "D")),
        ok: true,
        latencyMs: vocalRun.totalLatencyMs,
        iterations: vocalRun.trace.length,
      };
    }

    pairs.push({
      id: spec.id,
      sketchId: spec.sketchId,
      sketchSource: fx.source,
      prompt: spec.prompt,
      textOnly: textOnlyMetrics,
      withVocal: withVocalMetrics,
      deltas: {
        envelopeR: diffNum(textOnlyMetrics.envelopeR, withVocalMetrics.envelopeR, 2),
        onsetMedianErrMs: diffNum(
          textOnlyMetrics.onsetMedianErrMs,
          withVocalMetrics.onsetMedianErrMs,
          0,
        ),
        pitchR: diffNum(textOnlyMetrics.pitchR, withVocalMetrics.pitchR, 2),
      },
    });
  }

  return {
    schemaVersion: "1.0",
    mode: "llm-live",
    timestampIso: new Date().toISOString(),
    modelId,
    provider,
    pairs,
  };
}
