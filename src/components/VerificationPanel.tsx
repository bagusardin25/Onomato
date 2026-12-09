"use client";

import type { GateResult, VerificationReport } from "@/lib/analysis/gates";
import type { LimitResult } from "@/lib/analysis/intent-rules";
import type {
  BeforeRefinementSnapshot,
  BlindCriticSummary,
  LoopStage,
  RepairTraceStep,
} from "@/lib/pipeline/loop";

export type { BlindCriticSummary, RepairTraceStep };

export interface TraceMeta {
  source: "live" | "recorded";
  provider?: string;
  model?: string;
  recordedAt?: string;
  totalLatencyMs?: number;
}

export interface LiveLoopStatus {
  stage: LoopStage;
  message: string;
  iteration: number;
  maxRepairs: number;
}

interface VerificationPanelProps {
  report: VerificationReport | null;
  limits: LimitResult | null;
  llmLimit?: { isFundamentalLimit: boolean; reason?: string | null } | null;
  verifying: boolean;
  liveStatus?: LiveLoopStatus | null;
  repairTrace?: RepairTraceStep[];
  traceMeta?: TraceMeta | null;
  critic?: BlindCriticSummary | null;
  beforeRefinement?: BeforeRefinementSnapshot | null;
  onPlayBeforeRefinement?: () => void;
  onPlayAfterRefinement?: () => void;
}

function gateBadge(g: GateResult) {
  if (g.skipped) {
    return {
      text: "SKIP",
      cls: "bg-[#f4f5f9] border-[#e4e6ee] text-[#6e7382]",
    };
  }
  if (g.pass) {
    return {
      text: "PASS",
      cls: "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]",
    };
  }
  return {
    text: "FAIL",
    cls: "bg-[#fdecec] border-[#f8caca] text-[#b42318]",
  };
}

function stepKindLabel(step: RepairTraceStep): string {
  if (step.kind === "critic-refine") return "Critic Refine";
  if (step.kind === "repair") {
    return step.repairAttempt ? `Repair ${step.repairAttempt}/3` : "Repair";
  }
  return "Generate";
}

function formatMs(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function VerificationPanel({
  report,
  limits,
  llmLimit,
  verifying,
  liveStatus,
  repairTrace,
  traceMeta,
  critic,
  beforeRefinement,
  onPlayBeforeRefinement,
  onPlayAfterRefinement,
}: VerificationPanelProps) {
  const showLimitBanner = Boolean(limits?.isLikelyLimit || llmLimit?.isFundamentalLimit);
  const limitTitle = limits?.isLikelyLimit
    ? `Known DSP limit (${limits.kind?.replace(/_/g, " ")})`
    : "Known DSP limit (flagged by AI)";
  const limitBody =
    (limits?.isLikelyLimit ? limits.reason : null) ||
    llmLimit?.reason ||
    "This sound requires capabilities outside pure procedural Web Audio synthesis (such as intelligible speech or solo bowed acoustic articulation).";

  const isLoopBusy =
    Boolean(liveStatus) &&
    liveStatus!.stage !== "done" &&
    liveStatus!.stage !== "error" &&
    liveStatus!.stage !== "aborted";

  return (
    <div aria-label="Deterministic acoustic verification gates" className="flex flex-col gap-3">
      {/* Compact Overall Summary Line */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-[#5c6070]">
          <span>Deterministic Gates A–D</span>
          {(verifying || isLoopBusy) && (
            <span className="font-mono text-[11px] text-[#ff5303]">
              {isLoopBusy ? `Running (${liveStatus!.stage})…` : "Checking…"}
            </span>
          )}
        </div>

        {report && (
          <div className="flex flex-wrap items-center gap-1.5">
            {report.targetSource !== "none" && (
              <span className="rounded-full bg-white border border-[#e4e6ee] px-2 py-0.5 text-[10px] font-mono text-[#5c6070]">
                {report.targetSource === "rule" ? `Rule: ${report.ruleId}` : "LLM target"}
              </span>
            )}
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                showLimitBanner
                  ? "bg-[#fff5e5] border-[#fbe0b5] text-[#945200]"
                  : report.pass
                    ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]"
                    : "bg-[#fdecec] border-[#f8caca] text-[#b42318]"
              }`}
            >
              {showLimitBanner ? "Known Limit" : report.pass ? "Verified · Pass" : "Gate Fail"}
            </span>
          </div>
        )}
      </div>

      {/* Live closed-loop pipeline progress indicator */}
      {isLoopBusy && liveStatus && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#d5ddfb] bg-[#eef2ff] px-3 py-2 text-xs text-[#3538cd] flex items-center gap-2"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-[#3538cd] animate-pulse shrink-0"
          />
          <span className="font-mono text-[10px] font-semibold uppercase shrink-0">
            Iter #{liveStatus.iteration}
          </span>
          <span className="leading-snug">{liveStatus.message}</span>
        </div>
      )}

      {/* Honest limitation banner */}
      {showLimitBanner && (
        <div
          role="note"
          className="rounded-xl border border-[#fbe0b5] bg-[#fff5e5] p-3 text-xs text-[#7a4400] leading-relaxed"
        >
          <div className="font-semibold text-[#5c3200] mb-0.5">{limitTitle}</div>
          {limitBody}
        </div>
      )}

      {/* Gate A–D Clean Collapsible Rows (passing gates stay compact until clicked) */}
      {report ? (
        <div className="flex flex-col gap-2">
          {report.gates.map((g) => {
            const badge = gateBadge(g);
            return (
              <details
                key={g.gate}
                open={!g.pass}
                className="bg-white border border-[#e4e6ee] rounded-xl overflow-hidden"
              >
                <summary className="flex items-center justify-between gap-2 px-3.5 py-2.5 cursor-pointer select-none hover:bg-[#f8f9fc] transition-colors">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-xs font-semibold text-[#0d0d0f]">
                      Gate {g.gate}
                    </span>
                    <span className="text-xs text-[#5c6070] truncate">{g.title}</span>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold border shrink-0 ${badge.cls}`}
                  >
                    {badge.text}
                  </span>
                </summary>

                <div className="px-3.5 pb-3 pt-2 border-t border-[#eceef5] flex flex-col gap-1.5">
                  {g.skipped && g.skipReason && (
                    <p className="text-[11px] text-[#6e7382]">{g.skipReason}</p>
                  )}

                  {g.note && (
                    <p className="text-[11px] font-mono text-[#3538cd] bg-[#eef2ff] border border-[#d5ddfb] rounded-lg px-2.5 py-1">
                      {g.note}
                    </p>
                  )}

                  {g.checks.length > 0 && (
                    <ul className="flex flex-col gap-1">
                      {g.checks.map((ch) => (
                        <li
                          key={ch.id}
                          className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11px] font-mono tabular-nums"
                        >
                          <span className="text-[#373a45]">
                            <span
                              className={
                                ch.pass
                                  ? "text-[#0d6838] font-semibold mr-1.5"
                                  : "text-[#b42318] font-semibold mr-1.5"
                              }
                            >
                              {ch.pass ? "OK" : "FAIL"}
                            </span>
                            {ch.label}
                          </span>
                          <span className="text-[#6e7382]">
                            <span className="text-[#0d0d0f] font-medium">{ch.measured}</span>{" "}
                            <span className="text-[#8b90a0]">({ch.expected})</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {g.diagnostics.length > 0 && (
                    <div className="mt-1 rounded-lg border border-[#f8caca] bg-[#fdecec] p-2.5 text-[11px] text-[#b42318] flex flex-col gap-1">
                      {g.diagnostics.map((d, idx) => (
                        <p key={idx} className="leading-relaxed">
                          {d}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-[#6e7382]">Render a patch to run acoustic verification gates.</p>
      )}

      {/* Live or Recorded Self-Repair Timeline */}
      {repairTrace && repairTrace.length > 0 && (
        <div className="bg-white border border-[#e4e6ee] rounded-xl p-3.5 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-semibold text-[#0d0d0f]">
              {traceMeta?.source === "recorded" ? "Recorded AI Trace" : "Self-Repair Trace"} (
              {repairTrace.length})
            </span>
            {traceMeta && (
              <span className="text-[11px] font-mono text-[#6e7382] tabular-nums">
                {traceMeta.model ?? traceMeta.provider ?? "LLM"}
                {formatMs(traceMeta.totalLatencyMs) ? ` · ${formatMs(traceMeta.totalLatencyMs)}` : ""}
              </span>
            )}
          </div>

          <ol className="flex flex-col gap-1.5 text-[11px] font-mono">
            {repairTrace.map((step) => {
              const llmDur = formatMs(step.latencyMs);
              const dspDur = formatMs(step.verifyMs);
              const autoFixes = step.autoFixes ?? [];
              const fallbacks = step.fallbacks ?? [];
              const recipes = step.recipes ?? [];
              const hasDetails =
                step.diagnostics.length > 0 ||
                Boolean(step.note) ||
                Boolean(step.designNotes) ||
                autoFixes.length > 0 ||
                fallbacks.length > 0 ||
                recipes.length > 0;
              const statusLabel = step.pass
                ? step.kind === "critic-refine"
                  ? "REFINED"
                  : "PASS"
                : step.kind === "critic-refine"
                  ? "REVERTED"
                  : "REPAIR";

              return (
                <li
                  key={`${step.iteration}-${step.kind ?? "step"}`}
                  className="rounded-lg border border-[#eceef5] bg-[#f8f9fc] px-2.5 py-2 flex flex-col gap-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[#0d0d0f] font-semibold">
                        #{step.iteration} {stepKindLabel(step)}
                      </span>
                      {step.injectedFault && (
                        <span
                          title={step.injectedFault.description}
                          className="rounded-full bg-[#fff5e5] border border-[#fbe0b5] px-1.5 py-0.5 text-[9px] text-[#945200]"
                        >
                          FAULT
                        </span>
                      )}
                      {!step.pass && step.failedGates.length > 0 && (
                        <span className="text-[#b42318]">
                          Gate {step.failedGates.join(", ")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 tabular-nums">
                      {(llmDur || dspDur) && (
                        <span className="text-[10px] text-[#6e7382]">
                          {llmDur ? `AI ${llmDur}` : ""}
                          {llmDur && dspDur ? " · " : ""}
                          {dspDur ? `DSP ${dspDur}` : ""}
                        </span>
                      )}
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                          step.pass
                            ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]"
                            : "bg-[#fdecec] border-[#f8caca] text-[#b42318]"
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </div>
                  </div>

                  {hasDetails && (
                    <div className="flex flex-col gap-1 pt-1 border-t border-[#e8eaf0] font-sans text-[11px]">
                      {step.note && <p className="text-[#945200] leading-snug">{step.note}</p>}
                      {step.diagnostics.length > 0 && (
                        <ul className="list-disc pl-4 text-[#b42318] space-y-0.5">
                          {step.diagnostics.slice(0, 3).map((d, i) => (
                            <li key={i} className="leading-snug">
                              {d}
                            </li>
                          ))}
                        </ul>
                      )}
                      {step.designNotes && (
                        <p className="text-[#5c6070] leading-snug">{step.designNotes}</p>
                      )}
                      {autoFixes.length > 0 && (
                        <details className="text-[#4f5361]">
                          <summary className="cursor-pointer leading-snug">
                            Auto-fixed {autoFixes.length} structural slip{autoFixes.length === 1 ? "" : "s"} in the
                            model&apos;s output
                          </summary>
                          <ul className="list-disc pl-4 mt-1 space-y-0.5">
                            {autoFixes.slice(0, 8).map((f, i) => (
                              <li key={i} className="leading-snug">
                                {f}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {recipes.length > 0 && (
                        <p className="text-[#6e7382] leading-snug">
                          Reference recipe{recipes.length === 1 ? "" : "s"} given to the model:{" "}
                          {recipes.map((r) => `“${r}”`).join(", ")}
                        </p>
                      )}
                      {fallbacks.length > 0 && (
                        <p className="text-[#6e7382] leading-snug">
                          Answered by {step.modelId ?? "a backup model"} after {fallbacks.length} busy or failed
                          model{fallbacks.length === 1 ? "" : "s"}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Optional 2-Stage Blind Audio Critic Card */}
      {critic && (
        <div className="bg-white border border-[#e4e6ee] rounded-xl p-3.5 flex flex-col gap-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[#0d0d0f]">Blind Audio Critic</span>
            {critic.status === "ok" && critic.score !== undefined && (
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold border ${
                  critic.score >= 7
                    ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]"
                    : "bg-[#fff5e5] border-[#fbe0b5] text-[#945200]"
                }`}
              >
                {critic.score}/10 · {critic.blindMatch ? "Match" : "Mismatch"}
              </span>
            )}
          </div>

          {critic.status !== "ok" ? (
            <p className="text-[11px] text-[#945200] leading-relaxed">
              {critic.message ?? `Critic ${critic.status} — Gates A–D verified patch kept.`}
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-1.5 text-[11px]">
                <p className="text-[#373a45] leading-relaxed">
                  <span className="text-[#6e7382]">Blind hearing:</span> “{critic.blindSoundsLike}”
                </p>
                {critic.blindTags && critic.blindTags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {critic.blindTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-[#f4f5f9] border border-[#e4e6ee] px-2 py-0.5 text-[10px] font-mono text-[#4f5361]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {critic.gapDiagnosis && (
                <p className="text-[11px] text-[#5c6070] leading-relaxed">
                  <span className="text-[#0d0d0f] font-medium">Diagnosis:</span>{" "}
                  {critic.gapDiagnosis}
                </p>
              )}

              {critic.dspFixes && critic.dspFixes.length > 0 && (
                <ul className="list-disc pl-4 text-[11px] text-[#3538cd] space-y-0.5">
                  {critic.dspFixes.map((fix, i) => (
                    <li key={i}>{fix}</li>
                  ))}
                </ul>
              )}

              {beforeRefinement && (onPlayBeforeRefinement || onPlayAfterRefinement) && (
                <div className="mt-1 pt-2 border-t border-[#eceef5] flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-[#4f5361] font-medium">Compare A/B</span>
                  <div className="flex items-center gap-1.5">
                    {onPlayBeforeRefinement && (
                      <button
                        type="button"
                        onClick={onPlayBeforeRefinement}
                        className="rounded-full border border-[#e4e6ee] hover:border-[#0d0d0f] px-3 py-1 text-[11px] font-medium text-[#373a45] cursor-pointer"
                      >
                        ▶ Before ({beforeRefinement.score}/10)
                      </button>
                    )}
                    {onPlayAfterRefinement && (
                      <button
                        type="button"
                        onClick={onPlayAfterRefinement}
                        className="rounded-full bg-[#0d0d0f] hover:bg-[#24242a] text-white font-semibold px-3 py-1 text-[11px] cursor-pointer"
                      >
                        ▶ Refined
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
