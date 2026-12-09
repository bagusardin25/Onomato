import type { GateId } from "@/lib/analysis/gates";
import {
  runSynthesisLoop,
  type BlindCriticSummary,
  type ProviderChoice,
  type RepairTraceStep,
} from "@/lib/pipeline/loop";
import type { PatchInput } from "@/lib/schema/patch";
import type { Patch } from "@/lib/dsp/runtime";

export type EvalCategory = "foley" | "ui" | "scifi" | "ambient" | "abstract";

export interface EvalPromptEntry {
  id: string;
  category: EvalCategory;
  prompt: string;
}

export interface EvalPromptDataset {
  version: string;
  frozenAt: string;
  description: string;
  prompts: EvalPromptEntry[];
}

export interface EvalGateSummary {
  gate: GateId;
  pass: boolean;
  skipped: boolean;
  failedChecks: string[];
  diagnostics: string[];
}

export interface EvalPromptOutcome {
  id: string;
  category: EvalCategory;
  prompt: string;
  ok: boolean;
  error?: string;
  provider?: string;
  modelId?: string;
  latencyMs: number;
  iteration1Pass: boolean;
  finalPass: boolean;
  repairCount: number;
  targetSource: "rule" | "llm" | "none";
  ruleId: string | null;
  iteration1Gates: EvalGateSummary[];
  finalGates: EvalGateSummary[];
  failedDiagnostics: string[];
  designNotes?: string;
  isFundamentalLimit?: boolean;
  trace: RepairTraceStep[];
  critic: BlindCriticSummary | null;
  patch?: Patch | PatchInput;
}

export interface EvalCategoryStats {
  total: number;
  iteration1Pass: number;
  finalPass: number;
}

export interface EvalSummaryStats {
  total: number;
  completed: number;
  apiErrors: number;
  iteration1PassCount: number;
  iteration1PassRate: number;
  finalPassCount: number;
  finalPassRate: number;
  meanRepairIterations: number;
  meanLatencyMs: number;
  perGateFailCounts: Record<GateId, number>;
  criticEvaluatedCount: number;
  criticBlindMatchCount: number;
  criticBlindMatchRate: number | null;
  byCategory: Record<EvalCategory, EvalCategoryStats>;
}

export interface EvalRunResult {
  schemaVersion: "1.0";
  status: "completed" | "partial";
  gitSha: string;
  promptsVersion: string;
  promptsSha256: string;
  modelId: string;
  provider: string;
  useCritic: boolean;
  timestampIso: string;
  summary: EvalSummaryStats;
  outcomes: EvalPromptOutcome[];
}

/** Deterministic SHA-256 hex digest using Web Crypto (works identically in browser & Node 22). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Canonical string serialization for consistent prompts.json hashing across OS line endings. */
export function canonicalPromptsJson(dataset: EvalPromptDataset): string {
  return JSON.stringify(
    {
      version: dataset.version,
      frozenAt: dataset.frozenAt,
      prompts: dataset.prompts.map((p) => ({
        id: p.id,
        category: p.category,
        prompt: p.prompt,
      })),
    },
    null,
    2,
  );
}

/** Compute full, transparent eval aggregate statistics (including every failure). */
export function computeEvalSummary(outcomes: EvalPromptOutcome[]): EvalSummaryStats {
  const categories: EvalCategory[] = ["foley", "ui", "scifi", "ambient", "abstract"];
  const byCategory = Object.fromEntries(
    categories.map((c) => [c, { total: 0, iteration1Pass: 0, finalPass: 0 }]),
  ) as Record<EvalCategory, EvalCategoryStats>;

  const perGateFailCounts: Record<GateId, number> = { A: 0, B: 0, C: 0, D: 0 };

  let completed = 0;
  let apiErrors = 0;
  let iteration1PassCount = 0;
  let finalPassCount = 0;
  let totalRepairs = 0;
  let totalLatency = 0;
  let criticEvaluatedCount = 0;
  let criticBlindMatchCount = 0;

  for (const o of outcomes) {
    byCategory[o.category].total += 1;
    if (!o.ok) {
      apiErrors += 1;
      continue;
    }
    completed += 1;
    totalRepairs += o.repairCount;
    totalLatency += o.latencyMs;

    if (o.iteration1Pass) {
      iteration1PassCount += 1;
      byCategory[o.category].iteration1Pass += 1;
    }
    if (o.finalPass) {
      finalPassCount += 1;
      byCategory[o.category].finalPass += 1;
    }

    for (const g of o.finalGates) {
      if (!g.skipped && !g.pass) {
        perGateFailCounts[g.gate] += 1;
      }
    }

    if (o.critic?.status === "ok" && typeof o.critic.blindMatch === "boolean") {
      criticEvaluatedCount += 1;
      if (o.critic.blindMatch) criticBlindMatchCount += 1;
    }
  }

  const denom = Math.max(1, outcomes.length);
  const completedDenom = Math.max(1, completed);

  return {
    total: outcomes.length,
    completed,
    apiErrors,
    iteration1PassCount,
    iteration1PassRate: Number(((iteration1PassCount / denom) * 100).toFixed(1)),
    finalPassCount,
    finalPassRate: Number(((finalPassCount / denom) * 100).toFixed(1)),
    meanRepairIterations: Number((totalRepairs / completedDenom).toFixed(2)),
    meanLatencyMs: Math.round(totalLatency / completedDenom),
    perGateFailCounts,
    criticEvaluatedCount,
    criticBlindMatchCount,
    criticBlindMatchRate:
      criticEvaluatedCount > 0
        ? Number(((criticBlindMatchCount / criticEvaluatedCount) * 100).toFixed(1))
        : null,
    byCategory,
  };
}

export interface RunFrozenEvalOptions {
  dataset: EvalPromptDataset;
  gitSha?: string;
  provider?: ProviderChoice;
  byokKey?: string;
  useCritic?: boolean;
  includePatches?: boolean;
  limit?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  onPromptStart?: (entry: EvalPromptEntry, index: number, total: number) => void;
  onPromptDone?: (outcome: EvalPromptOutcome, index: number, total: number) => void;
}

/**
 * Execute the frozen 30-prompt eval set using the real closed-loop verification pipeline.
 * Works identically in the browser (/lab) and headlessly in Node (scripts/run-eval.mjs).
 */
export async function runFrozenEval(opts: RunFrozenEvalOptions): Promise<EvalRunResult> {
  const promptsSha256 = await sha256Hex(canonicalPromptsJson(opts.dataset));
  const entries =
    typeof opts.limit === "number" && opts.limit > 0
      ? opts.dataset.prompts.slice(0, opts.limit)
      : opts.dataset.prompts;

  const outcomes: EvalPromptOutcome[] = [];
  let observedModel = "unknown";
  let observedProvider: string = opts.provider ?? "auto";

  for (let i = 0; i < entries.length; i++) {
    if (opts.signal?.aborted) break;
    const entry = entries[i];
    opts.onPromptStart?.(entry, i, entries.length);

    let iter1Gates: EvalGateSummary[] = [];
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();

    const res = await runSynthesisLoop({
      prompt: entry.prompt,
      provider: opts.provider ?? "auto",
      byokKey: opts.byokKey,
      useCritic: Boolean(opts.useCritic),
      maxRepairs: 3,
      signal: opts.signal,
      fetchFn: opts.fetchFn,
      onProgress: (ev) => {
        if (ev.iteration === 1 && ev.latestVerify && iter1Gates.length === 0) {
          iter1Gates = ev.latestVerify.report.gates.map((g) => ({
            gate: g.gate,
            pass: g.pass,
            skipped: g.skipped,
            failedChecks: g.checks.filter((c) => !c.pass).map((c) => c.id),
            diagnostics: g.diagnostics,
          }));
        }
      },
    });

    const elapsedMs = Math.round(
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0,
    );

    let outcome: EvalPromptOutcome;
    if (!res.ok) {
      outcome = {
        id: entry.id,
        category: entry.category,
        prompt: entry.prompt,
        ok: false,
        error: `${res.code}: ${res.error}`,
        latencyMs: elapsedMs,
        iteration1Pass: false,
        finalPass: false,
        repairCount: 0,
        targetSource: "none",
        ruleId: null,
        iteration1Gates: [],
        finalGates: [],
        failedDiagnostics: [res.error],
        trace: res.trace,
        critic: null,
      };
      outcomes.push(outcome);
      opts.onPromptDone?.(outcome, i, entries.length);
      if (res.code === "NO_API_KEY" || res.code === "ABORTED") break;
      continue;
    }

    observedModel = res.modelId || observedModel;
    observedProvider = res.provider || observedProvider;

    const finalGates: EvalGateSummary[] = res.verifyResult.report.gates.map((g) => ({
      gate: g.gate,
      pass: g.pass,
      skipped: g.skipped,
      failedChecks: g.checks.filter((c) => !c.pass).map((c) => c.id),
      diagnostics: g.diagnostics,
    }));

    outcome = {
      id: entry.id,
      category: entry.category,
      prompt: entry.prompt,
      ok: true,
      provider: res.provider,
      modelId: res.modelId,
      latencyMs: res.totalLatencyMs,
      iteration1Pass: Boolean(res.trace[0]?.pass),
      finalPass: res.verifyResult.report.pass,
      repairCount: res.trace.filter((s) => s.kind === "repair").length,
      targetSource: res.verifyResult.report.targetSource,
      ruleId: res.verifyResult.report.ruleId,
      iteration1Gates: iter1Gates.length ? iter1Gates : finalGates,
      finalGates,
      failedDiagnostics: finalGates.filter((g) => !g.pass && !g.skipped).flatMap((g) => g.diagnostics),
      designNotes: res.designNotes,
      isFundamentalLimit: res.isFundamentalLimit,
      trace: res.trace,
      critic: res.critic,
      patch: opts.includePatches ? { ...res.patch, sketch: null } : undefined,
    };

    outcomes.push(outcome);
    opts.onPromptDone?.(outcome, i, entries.length);
  }

  return {
    schemaVersion: "1.0",
    status: outcomes.length === entries.length ? "completed" : "partial",
    gitSha: opts.gitSha ?? "browser",
    promptsVersion: opts.dataset.version,
    promptsSha256,
    modelId: observedModel,
    provider: observedProvider,
    useCritic: Boolean(opts.useCritic),
    timestampIso: new Date().toISOString(),
    summary: computeEvalSummary(outcomes),
    outcomes,
  };
}
