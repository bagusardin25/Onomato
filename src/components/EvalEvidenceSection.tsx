"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import frozenPromptsRaw from "../../eval/prompts.json";
import listeningAggregateRaw from "../../eval/listening-test.json";
import {
  runLiveVocalBaseline,
  runOfflinePresetBaseline,
  type BaselineRunResult,
} from "@/lib/eval/baseline-runner";
import {
  canonicalPromptsJson,
  runFrozenEval,
  sha256Hex,
  type EvalPromptDataset,
  type EvalRunResult,
} from "@/lib/eval/eval-runner";
import { getListeningProtocolMeta } from "@/lib/eval/listening-config";
import type { AggregatedListeningResults } from "@/lib/eval/listening-tally";
import latestBaselineRaw from "@/lib/eval/latest-baseline.json";
import latestEvalRaw from "@/lib/eval/latest-eval.json";
import type { ProviderChoice } from "@/lib/pipeline/loop";

const FROZEN_PROMPTS = frozenPromptsRaw as EvalPromptDataset;
const INITIAL_EVAL = latestEvalRaw as EvalRunResult | null;
const INITIAL_BASELINE = latestBaselineRaw as BaselineRunResult | null;
const LISTENING_AGG = listeningAggregateRaw as AggregatedListeningResults;

interface EvalEvidenceSectionProps {
  provider: ProviderChoice;
  byokKey: string;
  useCritic: boolean;
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function EvalEvidenceSection({ provider, byokKey, useCritic }: EvalEvidenceSectionProps) {
  const [promptsSha, setPromptsSha] = useState<string>("");
  const [evalResult, setEvalResult] = useState<EvalRunResult | null>(INITIAL_EVAL);
  const [runningEval, setRunningEval] = useState(false);
  const [evalProgress, setEvalProgress] = useState<string | null>(null);
  const [showAllEvalRows, setShowAllEvalRows] = useState(false);

  const [baseline, setBaseline] = useState<BaselineRunResult | null>(INITIAL_BASELINE);
  const [runningBaseline, setRunningBaseline] = useState(false);
  const [baselineMsg, setBaselineMsg] = useState<string | null>(null);

  const evalAbortRef = useRef<AbortController | null>(null);
  const baseAbortRef = useRef<AbortController | null>(null);

  const protocolMeta = useMemo(() => getListeningProtocolMeta(), []);

  useEffect(() => {
    let active = true;
    void sha256Hex(canonicalPromptsJson(FROZEN_PROMPTS)).then((h) => {
      if (active) setPromptsSha(h);
    });
    return () => {
      active = false;
      evalAbortRef.current?.abort();
      baseAbortRef.current?.abort();
    };
  }, []);

  const handleRunEval = useCallback(async () => {
    evalAbortRef.current?.abort();
    const ctrl = new AbortController();
    evalAbortRef.current = ctrl;
    setRunningEval(true);
    setEvalProgress(`Running 0 / ${FROZEN_PROMPTS.prompts.length} prompts…`);
    try {
      const res = await runFrozenEval({
        dataset: FROZEN_PROMPTS,
        gitSha: "browser",
        provider,
        byokKey,
        useCritic,
        signal: ctrl.signal,
        onPromptStart: (entry, idx, total) => {
          setEvalProgress(
            `[${idx + 1}/${total}] Running ${entry.id} (${entry.category}): “${entry.prompt}”…`,
          );
        },
      });
      setEvalResult(res);
      setEvalProgress(
        res.summary.apiErrors > 0 && res.summary.completed === 0
          ? res.outcomes[0]?.error ?? "Eval stopped (API key required)."
          : `Completed ${res.summary.completed}/${res.summary.total} · Iter-1 ${res.summary.iteration1PassRate}% → Post-repair ${res.summary.finalPassRate}%.`,
      );
    } finally {
      if (evalAbortRef.current === ctrl) setRunningEval(false);
    }
  }, [byokKey, provider, useCritic]);

  const handleRunOfflineBaseline = useCallback(async () => {
    setRunningBaseline(true);
    setBaselineMsg("Measuring hand-authored text-only vs. vocal-sketch presets on Gate D…");
    try {
      const res = await runOfflinePresetBaseline();
      setBaseline(res);
      setBaselineMsg("Zero-key preset baseline refreshed.");
    } finally {
      setRunningBaseline(false);
    }
  }, []);

  const handleRunLiveBaseline = useCallback(async () => {
    baseAbortRef.current?.abort();
    const ctrl = new AbortController();
    baseAbortRef.current = ctrl;
    setRunningBaseline(true);
    setBaselineMsg("Generating text-only vs. text + vocal sketch pairs via LLM…");
    try {
      const res = await runLiveVocalBaseline({
        provider,
        byokKey,
        signal: ctrl.signal,
        onStep: setBaselineMsg,
      });
      setBaseline(res);
      const anyErr = res.pairs.find((p) => !p.textOnly.ok || !p.withVocal.ok);
      setBaselineMsg(
        anyErr
          ? anyErr.textOnly.error ?? anyErr.withVocal.error ?? "Baseline stopped."
          : `Live LLM baseline complete (${res.modelId}).`,
      );
    } finally {
      if (baseAbortRef.current === ctrl) setRunningBaseline(false);
    }
  }, [byokKey, provider]);

  return (
    <section
      aria-label="Evaluation protocol and measured evidence"
      className="flex flex-col gap-5 pt-4 border-t border-[#eceef5]"
    >
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6e7382] mb-1">
          Reproducible Benchmarks
        </p>
        <h2 className="text-xl font-extrabold tracking-tight text-[#0d0d0f]">
          Measured Evaluation Evidence
        </h2>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Frozen 30-Prompt Eval Card */}
        <div className="editorial-card p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0d0d0f]">Frozen 30-Prompt Eval</h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-mono font-semibold border ${
                  evalResult && evalResult.summary.completed > 0
                    ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]"
                    : "bg-white border-[#e4e6ee] text-[#5c6070]"
                }`}
              >
                {evalResult && evalResult.summary.completed > 0
                  ? `${evalResult.summary.finalPassRate}% PASS`
                  : "30 PROMPTS"}
              </span>
            </div>

            <p className="text-xs text-[#5c6070] leading-relaxed">
              6 foley · 6 UI · 6 sci-fi · 6 ambient · 6 abstract in{" "}
              <code className="text-[#0d0d0f]">eval/prompts.json</code>.
              {promptsSha && (
                <>
                  {" "}
                  SHA <code className="text-[#4f5361]">{promptsSha.slice(0, 10)}…</code>
                </>
              )}
            </p>

            {evalResult && evalResult.summary.completed > 0 ? (
              <div className="bg-white border border-[#e4e6ee] rounded-xl p-3 text-[11px] font-mono flex flex-col gap-1.5 tabular-nums">
                <div className="flex justify-between text-[#4f5361]">
                  <span>Iter-1 → Post-repair</span>
                  <strong className="text-[#0d6838]">
                    {evalResult.summary.iteration1PassRate}% → {evalResult.summary.finalPassRate}%
                  </strong>
                </div>
                <div className="flex justify-between text-[#5c6070]">
                  <span>Repairs / latency</span>
                  <span>
                    {evalResult.summary.meanRepairIterations} ·{" "}
                    {(evalResult.summary.meanLatencyMs / 1000).toFixed(1)}s
                  </span>
                </div>
                <div className="flex justify-between text-[#5c6070]">
                  <span>Fails (A/B/C/D)</span>
                  <span>
                    {evalResult.summary.perGateFailCounts.A}/{evalResult.summary.perGateFailCounts.B}
                    /{evalResult.summary.perGateFailCounts.C}/{evalResult.summary.perGateFailCounts.D}
                  </span>
                </div>
                <div className="text-[10px] text-[#8b90a0] truncate">
                  {evalResult.modelId} · git {evalResult.gitSha}
                </div>
              </div>
            ) : (
              <div className="bg-white border border-[#e4e6ee] rounded-xl p-3 text-[11px] text-[#5c6070] leading-relaxed">
                Ready to run via <code className="text-[#0d0d0f]">npm run eval:run</code> or
                in-browser using the AI Traces provider/BYOK settings above.
              </div>
            )}

            {evalProgress && (
              <p
                role="status"
                aria-live="polite"
                className="text-[11px] font-mono text-[#3538cd] leading-snug"
              >
                {evalProgress}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {runningEval ? (
              <button
                type="button"
                onClick={() => evalAbortRef.current?.abort()}
                className="rounded-full bg-[#b42318] hover:bg-[#991b1b] text-white font-semibold text-xs px-4 py-2 cursor-pointer"
              >
                Stop Eval
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRunEval()}
                className="rounded-full bg-[#0d0d0f] hover:bg-[#24242a] text-white font-semibold text-xs px-4 py-2 cursor-pointer"
              >
                Run 30-Prompt Eval
              </button>
            )}
            {evalResult && evalResult.outcomes.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setShowAllEvalRows((v) => !v)}
                  className="rounded-full border border-[#cdd1df] bg-white hover:border-[#0d0d0f] text-[#0d0d0f] text-xs font-semibold px-3 py-2 cursor-pointer"
                >
                  {showAllEvalRows ? "Hide Table" : `Table (${evalResult.outcomes.length})`}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadJson(
                      `eval-${new Date().toISOString().slice(0, 10)}.json`,
                      evalResult,
                    )
                  }
                  className="rounded-full border border-[#e4e6ee] bg-white hover:border-[#0d0d0f] text-[#4f5361] text-xs font-medium px-3 py-2 cursor-pointer"
                >
                  JSON
                </button>
              </>
            )}
          </div>
        </div>

        {/* Text-Only vs. Vocal Baseline Card */}
        <div className="editorial-card p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0d0d0f]">Text vs. Vocal Baseline</h3>
              <span className="rounded-full bg-[#fff1eb] border border-[#ffd4c0] px-2.5 py-0.5 text-[10px] font-mono font-semibold text-[#b83900]">
                {baseline?.mode === "llm-live" ? "AI LIVE" : "ZERO-KEY"}
              </span>
            </div>

            <p className="text-xs text-[#5c6070] leading-relaxed">
              Measures Gate D contour match on the same vocal imitations with text only vs. text +
              vocal sketch bindings.
            </p>

            {baseline && baseline.pairs.length > 0 && (
              <div className="flex flex-col gap-2">
                {baseline.pairs.map((p) => (
                  <div
                    key={p.id}
                    className="bg-white border border-[#e4e6ee] rounded-xl p-3 text-[11px] font-mono flex flex-col gap-1 tabular-nums"
                  >
                    <div className="flex items-center justify-between text-[#0d0d0f]">
                      <span className="font-semibold">{p.id}</span>
                      {p.deltas.envelopeR !== null && (
                        <span className="text-[#0d6838] font-semibold">
                          Δenv {p.deltas.envelopeR >= 0 ? "+" : ""}
                          {p.deltas.envelopeR.toFixed(2)}
                        </span>
                      )}
                    </div>
                    <div className="flex justify-between text-[#6e7382]">
                      <span>Text only:</span>
                      <span
                        className={
                          p.textOnly.gateDPass
                            ? "text-[#0d6838] font-medium"
                            : "text-[#b42318] font-medium"
                        }
                      >
                        {p.textOnly.gateDPass ? "PASS" : "FAIL"} · r={p.textOnly.envelopeR ?? "—"} ·{" "}
                        {p.textOnly.onsetsOut ?? "—"}/{p.textOnly.onsetsIn ?? "—"}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#373a45]">
                      <span>+ Vocal:</span>
                      <span
                        className={
                          p.withVocal.gateDPass
                            ? "text-[#0d6838] font-semibold"
                            : "text-[#b42318] font-semibold"
                        }
                      >
                        {p.withVocal.gateDPass ? "PASS" : "FAIL"} · r={p.withVocal.envelopeR ?? "—"}{" "}
                        · {p.withVocal.onsetsOut ?? "—"}/{p.withVocal.onsetsIn ?? "—"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {baselineMsg && (
              <p
                role="status"
                aria-live="polite"
                className="text-[11px] font-mono text-[#b83900] leading-snug"
              >
                {baselineMsg}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={runningBaseline}
              onClick={() => void handleRunLiveBaseline()}
              className="rounded-full bg-[#ff5303] hover:bg-[#e54700] disabled:bg-[#d8dce8] disabled:text-[#8b90a0] text-white font-semibold text-xs px-4 py-2 cursor-pointer"
            >
              {runningBaseline ? "Running…" : "Run Live Baseline"}
            </button>
            <button
              type="button"
              disabled={runningBaseline}
              onClick={() => void handleRunOfflineBaseline()}
              className="rounded-full border border-[#cdd1df] bg-white hover:border-[#0d0d0f] text-[#0d0d0f] font-semibold text-xs px-3.5 py-2 cursor-pointer"
            >
              Presets
            </button>
          </div>
        </div>

        {/* Blind Human Listening Test Card */}
        <div className="editorial-card p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0d0d0f]">Blind Listening Test</h3>
              <span className="rounded-full bg-[#e6f8ee] border border-[#bcecd2] px-2.5 py-0.5 text-[10px] font-mono font-semibold text-[#0d6838]">
                LIVE
              </span>
            </div>

            <p className="text-xs text-[#5c6070] leading-relaxed">
              Zero-login browser-rendered protocol: 10 blind 4-choice sound IDs (vs. 25% chance) +
              3 vocal sketch rhythm match pairs.
            </p>

            <div className="bg-white border border-[#e4e6ee] rounded-xl p-3 text-[11px] font-mono flex flex-col gap-1.5 tabular-nums">
              <div className="flex justify-between text-[#373a45]">
                <span>Active deck</span>
                <span className="font-semibold text-[#0d0d0f]">{protocolMeta.version}</span>
              </div>
              <div className="flex justify-between text-[#5c6070]">
                <span>AI sounds in deck</span>
                <span>
                  {protocolMeta.llmCount}/{protocolMeta.total}
                </span>
              </div>
              <div className="flex justify-between text-[#5c6070]">
                <span>Collected listeners</span>
                <span>{LISTENING_AGG.participantCount}</span>
              </div>
              {LISTENING_AGG.task1.accuracyPct !== null && (
                <div className="flex justify-between text-[#0d6838] font-semibold">
                  <span>Task 1 ID accuracy</span>
                  <span>
                    {LISTENING_AGG.task1.accuracyPct}% (p={LISTENING_AGG.task1.binomialPValueVsChance})
                  </span>
                </div>
              )}
            </div>
          </div>

          <Link
            href="/listen"
            className="inline-flex items-center justify-center rounded-full bg-[#0d0d0f] hover:bg-[#24242a] text-white font-semibold text-xs px-4 py-2.5 transition-colors"
          >
            Open Listening Test →
          </Link>
        </div>
      </div>

      {/* Expandable Full 30-Prompt Eval Table */}
      {showAllEvalRows && evalResult && evalResult.outcomes.length > 0 && (
        <div className="bg-white border border-[#e4e6ee] rounded-2xl p-5 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-bold text-[#0d0d0f]">
              Full Eval Outcomes ({evalResult.outcomes.length}/{FROZEN_PROMPTS.prompts.length})
            </h3>
            <span className="text-[11px] font-mono text-[#6e7382]">
              SHA: {evalResult.promptsSha256.slice(0, 14)}… · {evalResult.timestampIso}
            </span>
          </div>
          <table className="w-full text-left text-xs font-mono border-collapse">
            <thead>
              <tr className="border-b border-[#e4e6ee] text-[#6e7382]">
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Category</th>
                <th className="py-2 pr-3">Prompt</th>
                <th className="py-2 pr-3">Iter 1</th>
                <th className="py-2 pr-3">Final</th>
                <th className="py-2 pr-3">Repairs</th>
                <th className="py-2">Latency / Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eceef5]">
              {evalResult.outcomes.map((o) => (
                <tr key={o.id} className="align-top">
                  <td className="py-2 pr-3 text-[#6e7382]">{o.id}</td>
                  <td className="py-2 pr-3 text-[#6e7382]">{o.category}</td>
                  <td className="py-2 pr-3 font-sans text-[#0d0d0f] max-w-xs">{o.prompt}</td>
                  <td
                    className={`py-2 pr-3 font-semibold ${
                      o.iteration1Pass ? "text-[#0d6838]" : "text-[#b42318]"
                    }`}
                  >
                    {o.ok ? (o.iteration1Pass ? "PASS" : "FAIL") : "ERR"}
                  </td>
                  <td
                    className={`py-2 pr-3 font-semibold ${
                      o.finalPass ? "text-[#0d6838]" : "text-[#b42318]"
                    }`}
                  >
                    {o.ok ? (o.finalPass ? "PASS" : "FAIL") : "ERR"}
                  </td>
                  <td className="py-2 pr-3 text-[#373a45] tabular-nums">{o.repairCount}</td>
                  <td className="py-2 text-[#5c6070] text-[11px] max-w-md">
                    <div>{(o.latencyMs / 1000).toFixed(1)}s</div>
                    {o.error && <div className="text-[#b42318]">{o.error}</div>}
                    {o.failedDiagnostics.slice(0, 2).map((d, i) => (
                      <div key={i} className="text-[#b42318] font-sans">
                        {d}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
