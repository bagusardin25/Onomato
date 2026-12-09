import { applyMacros, type Patch, type RuntimeSketch } from "@/lib/dsp/runtime";
import { bytesToBase64, encodeCriticWav } from "@/lib/dsp/wav";
import { repairBrief, type VerificationReport } from "@/lib/analysis/gates";
import { MAX_CRITIC_WAV_BYTES } from "@/lib/llm/schemas";
import type { AcousticTarget } from "@/lib/schema/patch";
import { summarizeSketch, type SketchSummary, type VocalSketchV1 } from "@/lib/vocal/contours";
import { verifyPatch, type VerifyPipelineResult } from "./verify";

export type ProviderChoice = "auto" | "google" | "openai" | "deepseek";

export type LoopStage =
  | "generating"
  | "verifying"
  | "repairing"
  | "critiquing"
  | "refining"
  | "done"
  | "error"
  | "aborted";

export type TraceStepKind = "generate" | "repair" | "critic-refine";

export interface InjectedFaultInfo {
  label: string;
  description: string;
}

export interface RepairTraceStep {
  iteration: number;
  kind?: TraceStepKind;
  repairAttempt?: number;
  pass: boolean;
  failedGates: string[];
  diagnostics: string[];
  latencyMs?: number;
  verifyMs?: number;
  provider?: string;
  modelId?: string;
  designNotes?: string;
  clamps?: string[];
  /** Structural LLM slips fixed deterministically before verification (see schema/autofix.ts). */
  autoFixes?: string[];
  /** Models that failed before one answered (busy, timeout, unparseable output). */
  fallbacks?: string[];
  /** Hand-built reference recipes retrieved for the prompt (prompt text of each). */
  recipes?: string[];
  note?: string;
  injectedFault?: InjectedFaultInfo;
}

export interface BlindCriticSummary {
  status: "ok" | "timeout" | "unavailable";
  blindSoundsLike?: string;
  blindTags?: string[];
  blindConfidence?: number;
  score?: number;
  blindMatch?: boolean;
  gapDiagnosis?: string;
  dspFixes?: string[];
  isFundamentalLimit?: boolean;
  provider?: string;
  modelId?: string;
  latencyMs?: number;
  message?: string;
  triggeredRefinement?: boolean;
  refinementAdopted?: boolean;
}

export interface BeforeRefinementSnapshot {
  patch: Patch;
  buffer: AudioBuffer | null;
  channels: Float32Array[] | null;
  report: VerificationReport;
  score: number;
  blindSoundsLike?: string;
}

export interface LoopProgressEvent {
  stage: LoopStage;
  message: string;
  iteration: number;
  maxRepairs: number;
  trace: RepairTraceStep[];
  latestVerify?: VerifyPipelineResult;
  latestPatch?: Patch;
  critic?: BlindCriticSummary | null;
}

export interface SynthesisLoopOptions {
  prompt: string;
  sketch?: VocalSketchV1 | null;
  runtimeSketch?: RuntimeSketch | null;
  provider?: ProviderChoice;
  byokKey?: string;
  useCritic?: boolean;
  voiceFollow?: number;
  sampleRate?: number;
  maxRepairs?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  verifyFn?: typeof verifyPatch;
  onProgress?: (event: LoopProgressEvent) => void;
}

export interface SynthesisLoopSuccess {
  ok: true;
  patch: Patch;
  verifyResult: VerifyPipelineResult;
  acousticTarget: AcousticTarget | null;
  designNotes: string;
  isFundamentalLimit: boolean;
  limitReason: string | null;
  provider: string;
  modelId: string;
  totalLatencyMs: number;
  trace: RepairTraceStep[];
  critic: BlindCriticSummary | null;
  beforeRefinement: BeforeRefinementSnapshot | null;
  warning?: string;
}

export type LoopErrorCode =
  | "NO_API_KEY"
  | "RATE_LIMITED"
  | "VALIDATION_ERROR"
  | "ABORTED"
  | "NETWORK_ERROR"
  | "GENERATION_FAILED"
  | "SCHEMA_ERROR";

export interface SynthesisLoopFailure {
  ok: false;
  code: LoopErrorCode;
  error: string;
  zeroKeyFallback?: boolean;
  retryAfterSec?: number;
  trace: RepairTraceStep[];
}

export type SynthesisLoopResult = SynthesisLoopSuccess | SynthesisLoopFailure;

interface ApiPatchResponse {
  patch: Patch;
  acousticTarget?: AcousticTarget | null;
  designNotes?: string;
  isFundamentalLimit?: boolean;
  limitReason?: string | null;
  clamps?: string[];
  autoFixes?: string[];
  fallbacks?: string[];
  recipes?: { id: string; prompt: string; matched?: string[] }[];
  provider?: string;
  modelId?: string;
  latencyMs?: number;
  error?: string;
  code?: string;
  zeroKeyFallback?: boolean;
  retryAfterSec?: number;
}

interface CandidateRecord {
  patch: Patch;
  verifyResult: VerifyPipelineResult;
  acousticTarget: AcousticTarget | null;
  designNotes: string;
  isFundamentalLimit: boolean;
  limitReason: string | null;
  provider: string;
  modelId: string;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function makeHeaders(byokKey?: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const trimmed = byokKey?.trim();
  if (trimmed) headers["x-byok-key"] = trimmed;
  return headers;
}

function failedGateIds(report: VerificationReport): string[] {
  return report.gates.filter((g) => !g.pass && !g.skipped).map((g) => g.gate);
}

function candidateScore(res: VerifyPipelineResult): number {
  let score = 0;
  if (res.report.pass) score += 10000;
  if (res.buffer) score += 1000;
  for (const g of res.report.gates) {
    if (g.pass || g.skipped) score += 100;
    for (const ch of g.checks) {
      if (ch.pass) score += 5;
    }
  }
  return score;
}

function isLowSnrInput(report: VerificationReport): boolean {
  const gateD = report.gates.find((g) => g.gate === "D");
  return Boolean(gateD && !gateD.skipped && gateD.checks.some((c) => c.id === "sketch_snr" && !c.pass));
}

function stripSketchForApi(patch: Patch): Patch {
  return {
    ...patch,
    sketch: null,
  };
}

function attachSketch(patch: Patch, runtimeSketch: RuntimeSketch | null): Patch {
  // Apply default macro positions so verification matches Studio & exported JS playback exactly.
  const withMacros = patch.macros?.length ? applyMacros(patch) : patch;
  return {
    ...withMacros,
    sketch: runtimeSketch,
  };
}

function clampDiagnostics(list: string[]): string[] {
  const cleaned = list
    .map((d) => d.trim().replace(/\s+/g, " ").slice(0, 480))
    .filter((d) => d.length > 0);
  if (cleaned.length > 0) return cleaned.slice(0, 20);
  return ["One or more acoustic verification gates failed. Check levels, routing, and contours."];
}

function mapApiErrorCode(status: number, rawCode?: string): LoopErrorCode {
  if (rawCode === "NO_API_KEY" || status === 503) return "NO_API_KEY";
  if (rawCode === "RATE_LIMITED" || status === 429) return "RATE_LIMITED";
  if (rawCode === "VALIDATION_ERROR" || rawCode === "INVALID_JSON" || status === 400) {
    return "VALIDATION_ERROR";
  }
  if (rawCode === "SCHEMA_NORMALIZE_FAILED") return "SCHEMA_ERROR";
  return "GENERATION_FAILED";
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === "AbortError";
}

async function postJson<T>(
  fetchFn: typeof fetch,
  url: string,
  body: unknown,
  byokKey?: string,
  signal?: AbortSignal,
): Promise<{ status: number; ok: boolean; data: T | null }> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: makeHeaders(byokKey),
    body: JSON.stringify(body),
    signal,
  });
  let data: T | null = null;
  try {
    data = (await res.json()) as T;
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

/**
 * Client-orchestrated closed-loop synthesis pipeline:
 *   POST /api/generate
 *     -> normalize + Gate A + OfflineAudioContext render (wet + dry pre-FX when spatial FX active) + Gates B–D
 *     -> up to 3 targeted POST /api/repair iterations on any gate failure
 *     -> optional 2-stage blind POST /api/critic (16 kHz mono WAV) + 1 refinement pass if score < 7
 *
 * Raw vocal recordings stay in the browser: only the compact numeric SketchSummary is sent to the API.
 */
export async function runSynthesisLoop(options: SynthesisLoopOptions): Promise<SynthesisLoopResult> {
  const startedAt = nowMs();
  const prompt = options.prompt.trim();
  const sketch = options.sketch ?? null;
  const runtimeSketch = options.runtimeSketch ?? null;
  const provider: ProviderChoice = options.provider ?? "auto";
  const byokKey = options.byokKey?.trim() || undefined;
  const useCritic = Boolean(options.useCritic);
  const voiceFollow = options.voiceFollow ?? 1;
  const sampleRate = options.sampleRate ?? 44100;
  const maxRepairs = Math.max(0, Math.min(3, Math.floor(options.maxRepairs ?? 3)));
  const signal = options.signal;
  const fetchFn = options.fetchFn ?? fetch;
  const verifyFn = options.verifyFn ?? verifyPatch;

  const trace: RepairTraceStep[] = [];
  const emit = (
    stage: LoopStage,
    message: string,
    iteration: number,
    extra?: Partial<LoopProgressEvent>,
  ) => {
    options.onProgress?.({
      stage,
      message,
      iteration,
      maxRepairs,
      trace: [...trace],
      ...extra,
    });
  };

  if (!prompt && !sketch) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: "Describe a sound or record a vocal imitation before generating.",
      trace,
    };
  }

  const sketchSummary: SketchSummary | null = sketch ? summarizeSketch(sketch) : null;
  const modeLabel =
    prompt && sketch ? "voice + text" : sketch ? "voice-only" : "text-only";

  // ── Step 1: Initial synthesis via POST /api/generate ───────────────────────
  emit("generating", `Designing DSP synth graph (${modeLabel})…`, 1);

  let genResp: { status: number; ok: boolean; data: ApiPatchResponse | null };
  try {
    genResp = await postJson<ApiPatchResponse>(
      fetchFn,
      "/api/generate",
      { prompt, sketchSummary, provider },
      byokKey,
      signal,
    );
  } catch (err) {
    if (isAbortError(err, signal)) {
      emit("aborted", "Synthesis cancelled.", 1);
      return { ok: false, code: "ABORTED", error: "Synthesis cancelled.", trace };
    }
    const msg =
      "Could not reach /api/generate. Offline / Zero-Key Mode stays active — play presets, tweak knobs, record imitations, or export WAV/JS locally.";
    emit("error", msg, 1);
    return {
      ok: false,
      code: "NETWORK_ERROR",
      error: msg,
      zeroKeyFallback: true,
      trace,
    };
  }

  if (!genResp.ok || !genResp.data?.patch) {
    const errData = genResp.data;
    const code = mapApiErrorCode(genResp.status, errData?.code);
    const error =
      errData?.error ??
      (genResp.status === 404
        ? "API route unavailable — Zero-Key Preset Mode remains fully functional."
        : `Synthesis failed (HTTP ${genResp.status}).`);
    emit("error", error, 1);
    return {
      ok: false,
      code,
      error,
      zeroKeyFallback: errData?.zeroKeyFallback ?? (code === "NO_API_KEY" || genResp.status === 404),
      retryAfterSec: errData?.retryAfterSec,
      trace,
    };
  }

  const genData = genResp.data;
  let currentPatch = attachSketch(genData.patch, runtimeSketch);
  let currentTarget: AcousticTarget | null = genData.acousticTarget ?? null;
  let currentNotes = genData.designNotes ?? "";
  let currentLimit = Boolean(genData.isFundamentalLimit);
  let currentLimitReason = genData.limitReason ?? null;
  let activeProvider = genData.provider ?? provider;
  let activeModelId = genData.modelId ?? "unknown";

  // ── Step 2: Verify Iteration #1 locally via OfflineAudioContext + Gates A–D ─
  emit("verifying", "Rendering audio offline & measuring Acoustic Gates A–D (Iter #1)…", 1);

  const v0 = nowMs();
  let currentVerify = await verifyFn(currentPatch, {
    prompt,
    declaredTarget: currentTarget,
    sampleRate,
    voiceFollow,
  });
  const verifyMs1 = Math.round(nowMs() - v0);

  if (currentVerify.patch) {
    currentPatch = currentVerify.patch;
  }

  const iter1Failed = failedGateIds(currentVerify.report);
  const iter1Diags = repairBrief(currentVerify.report);
  const iter1Step: RepairTraceStep = {
    iteration: 1,
    kind: "generate",
    pass: currentVerify.report.pass,
    failedGates: iter1Failed,
    diagnostics: iter1Diags,
    latencyMs: genData.latencyMs,
    verifyMs: verifyMs1,
    provider: activeProvider,
    modelId: activeModelId,
    designNotes: currentNotes,
    autoFixes: genData.autoFixes ?? [],
    fallbacks: genData.fallbacks ?? [],
    recipes: (genData.recipes ?? []).map((r) => r.prompt),
    clamps: [...(genData.clamps ?? []), ...currentVerify.clamps],
  };
  trace.push(iter1Step);

  let best: CandidateRecord = {
    patch: currentPatch,
    verifyResult: currentVerify,
    acousticTarget: currentTarget,
    designNotes: currentNotes,
    isFundamentalLimit: currentLimit,
    limitReason: currentLimitReason,
    provider: activeProvider,
    modelId: activeModelId,
  };
  let bestScore = candidateScore(currentVerify);

  emit(
    "verifying",
    currentVerify.report.pass
      ? "Iteration #1 passed all deterministic gates (A–D)."
      : `Iteration #1 failed Gate ${iter1Failed.join(", ")} — preparing auto-repair.`,
    1,
    { latestVerify: currentVerify, latestPatch: currentPatch },
  );

  // ── Step 3: Closed-Loop Auto-Repair (max 3 iterations) ─────────────────────
  let repairAttemptsUsed = 0;
  let warning: string | undefined;

  while (!currentVerify.report.pass && repairAttemptsUsed < maxRepairs) {
    if (signal?.aborted) {
      emit("aborted", "Synthesis cancelled during auto-repair.", repairAttemptsUsed + 1);
      return { ok: false, code: "ABORTED", error: "Synthesis cancelled.", trace };
    }

    // Check if the only blocker is an unfixable low-SNR vocal recording (e.g., Case 15 noisy whisper)
    const lowSnr = isLowSnrInput(currentVerify.report);
    const gateABPass = currentVerify.report.gates
      .filter((g) => g.gate === "A" || g.gate === "B")
      .every((g) => g.pass);

    if (lowSnr && gateABPass) {
      const lastStep = trace[trace.length - 1];
      if (lastStep) {
        lastStep.note =
          "Stopped auto-repair: input vocal recording SNR is below 14 dB (noisy/whispered), which DSP changes cannot fix.";
      }
      warning =
        "Input vocal recording has low dynamic range (< 14 dB SNR). Stopped auto-repair early — re-record closer to the mic or switch to text-only mode.";
      break;
    }

    repairAttemptsUsed += 1;
    const iterNum = repairAttemptsUsed + 1;
    const rawDiags = lowSnr
      ? currentVerify.report.gates
          .filter((g) => (g.gate === "A" || g.gate === "B") && !g.pass)
          .flatMap((g) => g.diagnostics)
      : repairBrief(currentVerify.report);
    const diagnostics = clampDiagnostics(rawDiags);

    const failedLabel = failedGateIds(currentVerify.report).join(", ");
    emit(
      "repairing",
      `Auto-repair ${repairAttemptsUsed}/${maxRepairs}: fixing Gate ${failedLabel}…`,
      iterNum,
      { latestVerify: currentVerify, latestPatch: currentPatch },
    );

    const patchToRepair = currentVerify.patch ?? best.patch;

    let repResp: { status: number; ok: boolean; data: ApiPatchResponse | null };
    try {
      repResp = await postJson<ApiPatchResponse>(
        fetchFn,
        "/api/repair",
        {
          prompt,
          patch: stripSketchForApi(patchToRepair),
          diagnostics,
          iteration: repairAttemptsUsed,
          sketchSummary,
          provider,
        },
        byokKey,
        signal,
      );
    } catch (err) {
      if (isAbortError(err, signal)) {
        emit("aborted", "Synthesis cancelled.", iterNum);
        return { ok: false, code: "ABORTED", error: "Synthesis cancelled.", trace };
      }
      warning = `Auto-repair ${repairAttemptsUsed}/${maxRepairs} network error — kept best rendered patch.`;
      break;
    }

    if (!repResp.ok || !repResp.data?.patch) {
      const msg = repResp.data?.error ?? `Repair request failed (HTTP ${repResp.status}).`;
      warning = `Auto-repair ${repairAttemptsUsed}/${maxRepairs} stopped (${msg}) — kept best verified patch.`;
      trace.push({
        iteration: iterNum,
        kind: "repair",
        repairAttempt: repairAttemptsUsed,
        pass: false,
        failedGates: failedGateIds(currentVerify.report),
        diagnostics: [msg],
        note: "Repair API error; previous best candidate preserved.",
      });
      break;
    }

    const repData = repResp.data;
    currentPatch = attachSketch(repData.patch, runtimeSketch);
    currentTarget = repData.acousticTarget ?? currentTarget;
    currentNotes = repData.designNotes ?? currentNotes;
    currentLimit = currentLimit || Boolean(repData.isFundamentalLimit);
    currentLimitReason = repData.limitReason ?? currentLimitReason;
    activeProvider = repData.provider ?? activeProvider;
    activeModelId = repData.modelId ?? activeModelId;

    emit("verifying", `Verifying repair #${repairAttemptsUsed} (Gates A–D)…`, iterNum);
    const vt0 = nowMs();
    currentVerify = await verifyFn(currentPatch, {
      prompt,
      declaredTarget: currentTarget,
      sampleRate,
      voiceFollow,
    });
    const verifyMs = Math.round(nowMs() - vt0);

    if (currentVerify.patch) {
      currentPatch = currentVerify.patch;
    }

    const stepFailed = failedGateIds(currentVerify.report);
    const stepDiags = repairBrief(currentVerify.report);
    trace.push({
      iteration: iterNum,
      kind: "repair",
      repairAttempt: repairAttemptsUsed,
      pass: currentVerify.report.pass,
      failedGates: stepFailed,
      diagnostics: stepDiags,
      latencyMs: repData.latencyMs,
      verifyMs,
      provider: activeProvider,
      modelId: activeModelId,
      designNotes: currentNotes,
      autoFixes: repData.autoFixes ?? [],
      fallbacks: repData.fallbacks ?? [],
      clamps: [...(repData.clamps ?? []), ...currentVerify.clamps],
    });

    const sc = candidateScore(currentVerify);
    if (sc >= bestScore) {
      bestScore = sc;
      best = {
        patch: currentPatch,
        verifyResult: currentVerify,
        acousticTarget: currentTarget,
        designNotes: currentNotes,
        isFundamentalLimit: currentLimit,
        limitReason: currentLimitReason,
        provider: activeProvider,
        modelId: activeModelId,
      };
    }

    emit(
      "verifying",
      currentVerify.report.pass
        ? `Repair #${repairAttemptsUsed} passed all gates (A–D).`
        : `Repair #${repairAttemptsUsed} still failing Gate ${stepFailed.join(", ")}.`,
      iterNum,
      { latestVerify: currentVerify, latestPatch: currentPatch },
    );
  }

  // ── Step 4: Optional Two-Stage Blind Audio Critic (+ 1 targeted refine) ────
  let criticReport: BlindCriticSummary | null = null;
  let beforeRefinement: BeforeRefinementSnapshot | null = null;

  if (useCritic && best.verifyResult.channels && !signal?.aborted) {
    const criticIter = trace.length + 1;
    emit(
      "critiquing",
      "Running 2-stage blind Audio Critic (Stage 1 listens without prompt, Stage 2 diagnoses)…",
      criticIter,
      { latestVerify: best.verifyResult, latestPatch: best.patch },
    );

    const sr = best.verifyResult.report.features?.sampleRate ?? sampleRate;
    const wavBytes = encodeCriticWav(best.verifyResult.channels, sr);

    if (wavBytes.byteLength > MAX_CRITIC_WAV_BYTES) {
      criticReport = {
        status: "unavailable",
        message: `Rendered WAV (${Math.round(wavBytes.byteLength / 1024)} KB) exceeds critic limit — Gates A–D verified patch kept.`,
      };
    } else {
      const criticPrompt =
        prompt || best.patch.name || "Synthesized sound effect driven by vocal imitation";
      try {
        const criticResp = await postJson<BlindCriticSummary & { error?: string }>(
          fetchFn,
          "/api/critic",
          {
            prompt: criticPrompt,
            wavBase64: bytesToBase64(wavBytes),
            provider,
          },
          byokKey,
          signal,
        );

        if (!criticResp.ok || !criticResp.data) {
          criticReport = {
            status: "unavailable",
            message:
              criticResp.data?.error ??
              `Audio Critic unavailable (HTTP ${criticResp.status}) — Gates A–D verified patch kept.`,
          };
        } else {
          criticReport = criticResp.data;
          if (criticReport.isFundamentalLimit) {
            best.isFundamentalLimit = true;
            if (!best.limitReason && criticReport.gapDiagnosis) {
              best.limitReason = criticReport.gapDiagnosis;
            }
          }
        }
      } catch (err) {
        if (isAbortError(err, signal)) {
          emit("aborted", "Synthesis cancelled during Audio Critic.", criticIter);
          return { ok: false, code: "ABORTED", error: "Synthesis cancelled.", trace };
        }
        criticReport = {
          status: "unavailable",
          message: "Audio Critic could not be reached — Gates A–D verified patch kept.",
        };
      }
    }

    emit("critiquing", "Audio Critic finished.", criticIter, {
      latestVerify: best.verifyResult,
      latestPatch: best.patch,
      critic: criticReport,
    });

    // Trigger 1 targeted refinement iteration if score < 7 and NOT a fundamental procedural limit
    if (
      criticReport?.status === "ok" &&
      typeof criticReport.score === "number" &&
      criticReport.score < 7 &&
      !criticReport.isFundamentalLimit &&
      !best.isFundamentalLimit &&
      !signal?.aborted
    ) {
      criticReport.triggeredRefinement = true;
      const refineIter = trace.length + 1;
      const apiIter = Math.max(1, Math.min(3, repairAttemptsUsed + 1));

      const criticDiagnostics = clampDiagnostics([
        `Blind Audio Critic scored ${criticReport.score}/10 (Stage 1 blind listener heard: "${criticReport.blindSoundsLike ?? "unrecognized"}"). Gap: ${criticReport.gapDiagnosis ?? "Timbre did not match prompt."}`,
        ...(criticReport.dspFixes ?? []).map((fix) => `Critic DSP fix: ${fix}`),
      ]);

      emit(
        "refining",
        `Critic scored ${criticReport.score}/10 — running 1 targeted refinement pass…`,
        refineIter,
        { latestVerify: best.verifyResult, latestPatch: best.patch, critic: criticReport },
      );

      try {
        const refResp = await postJson<ApiPatchResponse>(
          fetchFn,
          "/api/repair",
          {
            prompt,
            patch: stripSketchForApi(best.patch),
            diagnostics: criticDiagnostics,
            iteration: apiIter,
            sketchSummary,
            provider,
          },
          byokKey,
          signal,
        );

        if (refResp.ok && refResp.data?.patch) {
          const refPatch = attachSketch(refResp.data.patch, runtimeSketch);
          const rt0 = nowMs();
          const refVerify = await verifyFn(refPatch, {
            prompt,
            declaredTarget: refResp.data.acousticTarget ?? best.acousticTarget,
            sampleRate,
            voiceFollow,
          });
          const refVerifyMs = Math.round(nowMs() - rt0);
          const finalRefPatch = refVerify.patch ?? refPatch;

          const didNotRegress =
            refVerify.report.pass || (!best.verifyResult.report.pass && candidateScore(refVerify) >= bestScore);

          trace.push({
            iteration: refineIter,
            kind: "critic-refine",
            pass: refVerify.report.pass,
            failedGates: failedGateIds(refVerify.report),
            diagnostics: repairBrief(refVerify.report),
            latencyMs: refResp.data.latencyMs,
            verifyMs: refVerifyMs,
            provider: refResp.data.provider ?? best.provider,
            modelId: refResp.data.modelId ?? best.modelId,
            designNotes: refResp.data.designNotes ?? best.designNotes,
            autoFixes: refResp.data.autoFixes ?? [],
            fallbacks: refResp.data.fallbacks ?? [],
            clamps: [...(refResp.data.clamps ?? []), ...refVerify.clamps],
            note: didNotRegress
              ? "Adopted Critic refinement (verified against Gates A–D)."
              : "Critic refinement regressed deterministic gates; kept pre-refinement verified patch.",
          });

          if (didNotRegress && refVerify.buffer) {
            beforeRefinement = {
              patch: best.patch,
              buffer: best.verifyResult.buffer,
              channels: best.verifyResult.channels,
              report: best.verifyResult.report,
              score: criticReport.score,
              blindSoundsLike: criticReport.blindSoundsLike,
            };
            best = {
              patch: finalRefPatch,
              verifyResult: refVerify,
              acousticTarget: refResp.data.acousticTarget ?? best.acousticTarget,
              designNotes: refResp.data.designNotes ?? best.designNotes,
              isFundamentalLimit: best.isFundamentalLimit || Boolean(refResp.data.isFundamentalLimit),
              limitReason: refResp.data.limitReason ?? best.limitReason,
              provider: refResp.data.provider ?? best.provider,
              modelId: refResp.data.modelId ?? best.modelId,
            };
            criticReport.refinementAdopted = true;
          } else {
            criticReport.refinementAdopted = false;
          }
        } else {
          criticReport.refinementAdopted = false;
        }
      } catch (err) {
        if (isAbortError(err, signal)) {
          emit("aborted", "Synthesis cancelled during refinement.", refineIter);
          return { ok: false, code: "ABORTED", error: "Synthesis cancelled.", trace };
        }
        criticReport.refinementAdopted = false;
      }
    }
  }

  const totalLatencyMs = Math.round(nowMs() - startedAt);
  emit(
    "done",
    best.verifyResult.report.pass
      ? `Verified in ${trace.length} iteration${trace.length === 1 ? "" : "s"} (${(totalLatencyMs / 1000).toFixed(1)}s).`
      : `Finished after ${trace.length} iteration${trace.length === 1 ? "" : "s"} with remaining gate diagnostics.`,
    trace.length,
    { latestVerify: best.verifyResult, latestPatch: best.patch, critic: criticReport },
  );

  return {
    ok: true,
    patch: best.patch,
    verifyResult: best.verifyResult,
    acousticTarget: best.acousticTarget,
    designNotes: best.designNotes,
    isFundamentalLimit: best.isFundamentalLimit,
    limitReason: best.limitReason,
    provider: best.provider,
    modelId: best.modelId,
    totalLatencyMs,
    trace,
    critic: criticReport,
    beforeRefinement,
    warning,
  };
}
