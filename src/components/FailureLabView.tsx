"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StudioPlayer } from "@/lib/dsp/player";
import { runSynthesisLoop, type ProviderChoice } from "@/lib/pipeline/loop";
import { verifyPatch, type VerifyPipelineResult } from "@/lib/pipeline/verify";
import {
  getSketchFixture,
  LAB_CASES,
  resolveCasePatch,
  type CaseCategory,
  type LabCase,
  type RecordedTrace,
} from "@/lib/presets/catalog";
import { AppHeader } from "./AppHeader";
import { EvalEvidenceSection } from "./EvalEvidenceSection";

type FilterCat = "all" | CaseCategory;

function categoryStyle(cat: CaseCategory) {
  if (cat === "typical") {
    return { label: "Typical", cls: "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]" };
  }
  if (cat === "confusing") {
    return { label: "Edge / Confusing", cls: "bg-[#fff5e5] border-[#fbe0b5] text-[#945200]" };
  }
  return { label: "Known Failure", cls: "bg-[#fdecec] border-[#f8caca] text-[#b42318]" };
}

export function FailureLabView() {
  const [filter, setFilter] = useState<FilterCat>("all");
  const [results, setResults] = useState<Record<string, VerifyPipelineResult>>({});
  const [llmResults, setLlmResults] = useState<Record<string, VerifyPipelineResult>>({});
  const [sessionTraces, setSessionTraces] = useState<Record<string, RecordedTrace>>({});
  const [runningAll, setRunningAll] = useState(false);
  const [progressCount, setProgressCount] = useState(0);
  const [playingKey, setPlayingKey] = useState<string | null>(null);

  const [showRecorder, setShowRecorder] = useState(false);
  const [provider, setProvider] = useState<ProviderChoice>("auto");
  const [byokKey, setByokKey] = useState("");
  const [useCritic, setUseCritic] = useState(false);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [recordingBatch, setRecordingBatch] = useState(false);
  const [recorderMsg, setRecorderMsg] = useState<string | null>(null);

  const playerRef = useRef<StudioPlayer | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const getPlayer = useCallback(() => {
    if (!playerRef.current) playerRef.current = new StudioPlayer();
    return playerRef.current;
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      playerRef.current?.dispose();
    };
  }, []);

  const getEffectiveTrace = useCallback(
    (c: LabCase): RecordedTrace | null => sessionTraces[c.id] ?? c.trace ?? null,
    [sessionTraces],
  );

  const verifySingleCase = useCallback(async (c: LabCase): Promise<VerifyPipelineResult> => {
    const res = await verifyPatch(resolveCasePatch(c), {
      prompt: c.prompt,
      declaredTarget: c.declaredTarget ?? null,
    });
    setResults((prev) => ({ ...prev, [c.id]: res }));
    return res;
  }, []);

  const verifyLlmCase = useCallback(
    async (c: LabCase, trace: RecordedTrace): Promise<VerifyPipelineResult | null> => {
      if (!trace.patch) return null;
      const patchWithSketch = c.sketchId
        ? { ...trace.patch, sketch: getSketchFixture(c.sketchId).runtimeSketch }
        : trace.patch;
      const res = await verifyPatch(patchWithSketch, {
        prompt: c.prompt,
        declaredTarget: trace.declaredTarget ?? c.declaredTarget ?? null,
      });
      setLlmResults((prev) => ({ ...prev, [c.id]: res }));
      return res;
    },
    [],
  );

  const handleRunAll = useCallback(async () => {
    setRunningAll(true);
    setProgressCount(0);
    for (let i = 0; i < LAB_CASES.length; i++) {
      const c = LAB_CASES[i];
      await verifySingleCase(c);
      const tr = getEffectiveTrace(c);
      if (tr?.patch) await verifyLlmCase(c, tr);
      setProgressCount(i + 1);
    }
    setRunningAll(false);
  }, [getEffectiveTrace, verifyLlmCase, verifySingleCase]);

  const handlePlayCase = useCallback(
    async (c: LabCase, variant: "preset" | "llm" = "preset") => {
      const key = `${c.id}:${variant}`;
      const player = getPlayer();
      if (playingKey === key) {
        player.stop(true);
        setPlayingKey(null);
        return;
      }
      let res: VerifyPipelineResult | null = null;
      if (variant === "llm") {
        const trace = getEffectiveTrace(c);
        if (!trace?.patch) return;
        res = llmResults[c.id] ?? (await verifyLlmCase(c, trace));
      } else {
        res = results[c.id] ?? (await verifySingleCase(c));
      }
      if (!res?.buffer) return;
      setPlayingKey(key);
      await player.playBuffer(res.buffer);
      setPlayingKey((cur) => (cur === key ? null : cur));
    },
    [getEffectiveTrace, getPlayer, llmResults, playingKey, results, verifyLlmCase, verifySingleCase],
  );

  const runLiveTraceForCase = useCallback(
    async (c: LabCase, signal: AbortSignal): Promise<boolean> => {
      setRecordingId(c.id);
      const fx = c.sketchId ? getSketchFixture(c.sketchId) : null;
      const res = await runSynthesisLoop({
        prompt: c.prompt,
        sketch: fx?.sketch ?? null,
        runtimeSketch: fx?.runtimeSketch ?? null,
        provider,
        byokKey,
        useCritic,
        maxRepairs: 3,
        signal,
        onProgress: (ev) => {
          setRecorderMsg(`[#${c.num} ${c.id}] ${ev.message}`);
        },
      });
      if (!res.ok) {
        setRecorderMsg(`[#${c.num} ${c.id}] ${res.error}`);
        return false;
      }

      const patchWithoutSketch = { ...res.patch, sketch: null };
      const recorded: RecordedTrace = {
        provider: res.provider,
        model: res.modelId,
        recordedAt: new Date().toISOString(),
        totalLatencyMs: res.totalLatencyMs,
        finalPass: res.verifyResult.report.pass,
        iteration1Pass: Boolean(res.trace[0]?.pass),
        repairCount: res.trace.filter((s) => s.kind === "repair").length,
        designNotes: res.designNotes,
        isFundamentalLimit: res.isFundamentalLimit,
        limitReason: res.limitReason,
        patch: patchWithoutSketch,
        declaredTarget: res.acousticTarget,
        iterations: res.trace,
        critic: res.critic,
      };
      setSessionTraces((prev) => ({ ...prev, [c.id]: recorded }));
      setLlmResults((prev) => ({ ...prev, [c.id]: res.verifyResult }));
      return true;
    },
    [byokKey, provider, useCritic],
  );

  const handleRecordSingle = useCallback(
    async (c: LabCase) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setRecorderMsg(null);
      try {
        await runLiveTraceForCase(c, ctrl.signal);
      } finally {
        if (abortRef.current === ctrl) setRecordingId(null);
      }
    },
    [runLiveTraceForCase],
  );

  const handleRecordAll = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRecordingBatch(true);
    setRecorderMsg("Starting live LLM trace run across all 15 Lab prompts…");
    let okCount = 0;
    try {
      for (const c of LAB_CASES) {
        if (ctrl.signal.aborted) break;
        const ok = await runLiveTraceForCase(c, ctrl.signal);
        if (!ok) break;
        okCount += 1;
      }
      if (!ctrl.signal.aborted && okCount === LAB_CASES.length) {
        setRecorderMsg(
          `Completed all ${okCount}/15 live LLM traces. Click “Download recorded-traces.json” to save them.`,
        );
      }
    } finally {
      if (abortRef.current === ctrl) {
        setRecordingId(null);
        setRecordingBatch(false);
      }
    }
  }, [runLiveTraceForCase]);

  const handleDownloadTraces = useCallback(() => {
    const merged: Record<string, RecordedTrace> = {};
    for (const c of LAB_CASES) {
      const tr = getEffectiveTrace(c);
      if (tr) merged[c.id] = tr;
    }
    const blob = new Blob([JSON.stringify(merged, null, 2) + "\n"], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "recorded-traces.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [getEffectiveTrace]);

  const visibleCases = useMemo(
    () => (filter === "all" ? LAB_CASES : LAB_CASES.filter((c) => c.category === filter)),
    [filter],
  );

  const verifiedList = Object.values(results);
  const passCount = verifiedList.filter((r) => r.report.pass && !r.limits.isLikelyLimit).length;
  const limitCount = verifiedList.filter((r) => r.limits.isLikelyLimit).length;
  const gateFailCount = verifiedList.filter((r) => !r.report.pass).length;

  const recordedCount = LAB_CASES.filter((c) => Boolean(getEffectiveTrace(c))).length;
  const multiIterRepairCount = LAB_CASES.filter((c) => {
    const tr = getEffectiveTrace(c);
    return tr && tr.repairCount > 0 && !tr.injectedFault;
  }).length;

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <AppHeader
        active="lab"
        skipLabel="Skip to test lab"
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowRecorder((s) => !s)}
              aria-expanded={showRecorder}
              className={`rounded-full border px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                showRecorder
                  ? "border-[#0d0d0f] bg-[#f4f5f9] text-[#0d0d0f]"
                  : "border-[#e4e6ee] hover:border-[#0d0d0f] text-[#373a45]"
              }`}
            >
              AI Traces ({recordedCount}/15)
            </button>
            <button
              type="button"
              disabled={runningAll}
              onClick={handleRunAll}
              className="rounded-full bg-[#0d0d0f] hover:bg-[#24242a] disabled:bg-[#d8dce8] disabled:text-[#8b90a0] text-white font-semibold text-xs px-4 py-2 transition-colors cursor-pointer"
            >
              {runningAll
                ? `Verifying ${progressCount}/15…`
                : verifiedList.length === LAB_CASES.length
                  ? "Re-Verify All 15"
                  : "Verify All 15"}
            </button>
          </>
        }
      />

      <main
        id="main-content"
        className="mx-auto max-w-6xl w-full px-4 sm:px-6 pt-8 pb-14 flex flex-col gap-6 flex-1"
      >
        {/* Editorial Intro + Mews-Style Crisp Summary Strip */}
        <div className="flex flex-col gap-5">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#ff5303] mb-1">
              Verification & Honest Limits
            </p>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-[-0.03em] leading-[1.1] text-[#0d0d0f]">
              Test &amp; Failure Lab
            </h1>
            <p className="text-sm text-[#5c6070] mt-1.5 max-w-2xl">
              15 live-playable cases across typical prompts, edge conflicts, and genuine procedural
              DSP limits — verified directly in your browser with zero API keys required.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="editorial-stage p-4 sm:p-5 flex flex-col justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-zinc-400">
                Total Cases
              </span>
              <div className="text-3xl font-extrabold tracking-tight tabular-nums text-white">
                15
              </div>
              <span className="text-[11px] text-zinc-400 font-mono">
                {verifiedList.length}/15 measured live
              </span>
            </div>
            <div className="rounded-2xl bg-[#e6f8ee] p-4 sm:p-5 flex flex-col justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#0d6838]">
                Typical
              </span>
              <div className="text-3xl font-extrabold tracking-tight tabular-nums text-[#0d0d0f]">
                7
              </div>
              <span className="text-[11px] text-[#0d6838]">Showcase &amp; vocal</span>
            </div>
            <div className="rounded-2xl bg-[#fff5e5] p-4 sm:p-5 flex flex-col justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#945200]">
                Edge / Confusing
              </span>
              <div className="text-3xl font-extrabold tracking-tight tabular-nums text-[#0d0d0f]">
                4
              </div>
              <span className="text-[11px] text-[#945200]">Abstract &amp; conflicts</span>
            </div>
            <div className="rounded-2xl bg-[#fdecec] p-4 sm:p-5 flex flex-col justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#b42318]">
                Known Failures
              </span>
              <div className="text-3xl font-extrabold tracking-tight tabular-nums text-[#0d0d0f]">
                4
              </div>
              <span className="text-[11px] text-[#b42318]">Honest DSP bounds</span>
            </div>
          </div>
        </div>

        {/* Collapsible Live LLM Trace Recorder */}
        {showRecorder && (
          <section
            aria-label="Live LLM trace recorder"
            className="editorial-card p-5 flex flex-col gap-4 border border-[#0d0d0f]/15"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#0d0d0f]">Live AI Trace Recorder</h2>
                <p className="text-xs text-[#5c6070] mt-0.5">
                  Run the real synthesis + auto-repair loop across all 15 Lab prompts (or run{" "}
                  <code className="text-[#0d0d0f]">npm run record:traces</code> locally). Genuine
                  multi-iteration repairs recorded:{" "}
                  <strong className="text-[#0d0d0f]">{multiIterRepairCount}</strong>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {recordingBatch ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="rounded-full bg-[#b42318] hover:bg-[#991b1b] text-white font-semibold text-xs px-4 py-2 cursor-pointer"
                  >
                    Stop Batch
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(recordingId)}
                    onClick={handleRecordAll}
                    className="rounded-full bg-[#ff5303] hover:bg-[#e54700] disabled:bg-[#d8dce8] disabled:text-[#8b90a0] text-white font-semibold text-xs px-4 py-2 cursor-pointer"
                  >
                    Record All 15 Live
                  </button>
                )}
                {recordedCount > 0 && (
                  <button
                    type="button"
                    onClick={handleDownloadTraces}
                    className="rounded-full border border-[#cdd1df] bg-white hover:border-[#0d0d0f] text-[#0d0d0f] font-semibold text-xs px-3.5 py-2 cursor-pointer"
                  >
                    Download JSON
                  </button>
                )}
              </div>
            </div>

            <div className="bg-white border border-[#e4e6ee] rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="flex flex-col gap-1">
                <label htmlFor="lab-provider" className="text-[#4f5361] font-semibold">
                  Provider
                </label>
                <select
                  id="lab-provider"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ProviderChoice)}
                  className="rounded-xl border border-[#e4e6ee] bg-[#f4f5f9] px-3 py-1.5 text-[#0d0d0f]"
                >
                  <option value="auto">Auto (Gemini 3.5 Flash → fallback)</option>
                  <option value="google">Google Gemini</option>
                  <option value="openai">OpenAI</option>
                  <option value="deepseek">DeepSeek</option>
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="lab-byok" className="text-[#4f5361] font-semibold">
                  Optional BYOK Key (memory only)
                </label>
                <input
                  id="lab-byok"
                  type="password"
                  value={byokKey}
                  onChange={(e) => setByokKey(e.target.value)}
                  placeholder="Leave blank to use server env key"
                  autoComplete="off"
                  className="rounded-xl border border-[#e4e6ee] bg-[#f4f5f9] px-3 py-1.5 text-[#0d0d0f] font-mono placeholder:text-[#8b90a0]"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-[#0d0d0f] font-medium self-end pb-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useCritic}
                  onChange={(e) => setUseCritic(e.target.checked)}
                  className="accent-[#ff5303] h-3.5 w-3.5 rounded cursor-pointer"
                />
                <span>Include 2-Stage Blind Critic</span>
              </label>
            </div>

            {recorderMsg && (
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl border border-[#d5ddfb] bg-[#eef2ff] px-3.5 py-2 text-xs font-mono text-[#3538cd]"
              >
                {recorderMsg}
              </div>
            )}
          </section>
        )}

        {/* Filter Pills + Live Run Counter */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eceef5] pb-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "all", label: "All 15 Cases" },
                { id: "typical", label: "Typical (7)" },
                { id: "confusing", label: "Edge / Confusing (4)" },
                { id: "failure", label: "Known Failures (4)" },
              ] as { id: FilterCat; label: string }[]
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? "bg-[#0d0d0f] text-white border-[#0d0d0f]"
                      : "bg-white hover:border-[#0d0d0f]/40 border-[#e4e6ee] text-[#4f5361]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {verifiedList.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono tabular-nums">
              <span className="rounded-full bg-[#e6f8ee] px-2.5 py-0.5 text-[#0d6838] font-semibold">
                PASS {passCount}
              </span>
              <span className="rounded-full bg-[#fff5e5] px-2.5 py-0.5 text-[#945200] font-semibold">
                LIMIT {limitCount}
              </span>
              <span className="rounded-full bg-[#fdecec] px-2.5 py-0.5 text-[#b42318] font-semibold">
                FAIL {gateFailCount}
              </span>
            </div>
          )}
        </div>

        {/* 15-Case Clean Editorial Matrix */}
        <section aria-label="15 test cases matrix" className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {visibleCases.map((c) => {
            const cat = categoryStyle(c.category);
            const res = results[c.id];
            const llmRes = llmResults[c.id];
            const trace = getEffectiveTrace(c);
            const isPlayingPreset = playingKey === `${c.id}:preset`;
            const isPlayingLlm = playingKey === `${c.id}:llm`;
            const isRecordingThis = recordingId === c.id;
            const sketchFixture = c.sketchId ? getSketchFixture(c.sketchId) : null;

            return (
              <article key={c.id} className="editorial-card p-5 sm:p-6 flex flex-col gap-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      <span className="font-mono text-[11px] font-semibold text-[#8b90a0]">
                        #{String(c.num).padStart(2, "0")}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold border ${cat.cls}`}
                      >
                        {cat.label}
                      </span>
                      <span className="rounded-full bg-white border border-[#e4e6ee] px-2 py-0.5 text-[10px] font-medium text-[#5c6070]">
                        {c.origin === "hand-authored" ? "Hand-authored" : "AI-generated"}
                      </span>
                      {sketchFixture && (
                        <span className="rounded-full bg-[#fff1eb] border border-[#ffd4c0] px-2 py-0.5 text-[10px] font-medium text-[#b83900]">
                          Voice ({sketchFixture.source})
                        </span>
                      )}
                    </div>
                    <h2 className="text-base font-bold text-[#0d0d0f] tracking-tight leading-snug">
                      {c.title}
                    </h2>
                    <p className="text-xs font-mono text-[#5c6070] mt-1">“{c.prompt}”</p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handlePlayCase(c, "preset")}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                        isPlayingPreset
                          ? "bg-[#0d0d0f] text-white"
                          : "bg-[#ff5303] hover:bg-[#e54700] text-white"
                      }`}
                    >
                      {isPlayingPreset ? "■ Stop" : "▶ Play"}
                    </button>
                    <Link
                      href={`/?case=${c.id}`}
                      className="rounded-full border border-[#cdd1df] bg-white hover:border-[#0d0d0f] px-3 py-1.5 text-xs font-semibold text-[#0d0d0f] transition-colors"
                    >
                      Studio →
                    </Link>
                  </div>
                </div>

                <p className="text-xs text-[#4f5361] leading-relaxed">{c.notes}</p>

                <div className="bg-white border border-[#e4e6ee] rounded-xl p-3 text-xs text-[#4f5361] leading-relaxed">
                  <span className="font-semibold text-[#0d0d0f]">Expected: </span>
                  {c.expectation}
                </div>

                {/* Recorded or Live LLM Trace Card */}
                {trace && (
                  <div className="bg-white border border-[#d5ddfb] rounded-xl p-3.5 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                        <span className="rounded-full bg-[#eef2ff] border border-[#d5ddfb] px-2 py-0.5 text-[10px] font-semibold text-[#3538cd]">
                          AI Trace
                        </span>
                        <span className="text-[#4f5361]">{trace.model}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                            trace.finalPass
                              ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]"
                              : "bg-[#fdecec] border-[#f8caca] text-[#b42318]"
                          }`}
                        >
                          {trace.finalPass ? "PASS" : "FAIL"}
                        </span>
                        {trace.repairCount > 0 && (
                          <span className="text-[#945200]">
                            {trace.repairCount} repair{trace.repairCount === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>

                      {trace.patch && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handlePlayCase(c, "llm")}
                            className={`rounded-full px-3 py-1 text-[11px] font-semibold cursor-pointer ${
                              isPlayingLlm
                                ? "bg-[#b42318] text-white"
                                : "bg-[#0d0d0f] hover:bg-[#24242a] text-white"
                            }`}
                          >
                            {isPlayingLlm ? "■ Stop AI" : "▶ Play AI"}
                          </button>
                          <Link
                            href={`/?case=${c.id}&variant=llm`}
                            className="rounded-full border border-[#e4e6ee] hover:border-[#0d0d0f] px-2.5 py-1 text-[11px] font-medium text-[#373a45]"
                          >
                            Inspect →
                          </Link>
                        </div>
                      )}
                    </div>

                    {trace.designNotes && (
                      <p className="text-[11px] text-[#5c6070] leading-snug">{trace.designNotes}</p>
                    )}

                    <ol className="flex flex-col gap-1 text-[11px] font-mono">
                      {trace.iterations.map((step) => (
                        <li
                          key={`${step.iteration}-${step.kind ?? "s"}`}
                          className="flex flex-wrap items-center justify-between gap-2 text-[#4f5361]"
                        >
                          <span>
                            Iter #{step.iteration}:{" "}
                            {step.pass
                              ? "All gates passed"
                              : `Failed Gate ${step.failedGates.join(", ")}`}
                          </span>
                          <span
                            className={
                              step.pass
                                ? "text-[#0d6838] font-semibold"
                                : "text-[#b42318] font-semibold"
                            }
                          >
                            {step.pass ? "PASS" : "REPAIR"}
                          </span>
                        </li>
                      ))}
                    </ol>

                    {trace.critic?.status === "ok" && (
                      <div className="text-[11px] text-[#4f5361] border-t border-[#eceef5] pt-1.5">
                        <span className="text-[#3538cd] font-mono font-semibold">
                          Critic {trace.critic.score}/10:
                        </span>{" "}
                        “{trace.critic.blindSoundsLike}”
                      </div>
                    )}

                    {llmRes?.report.features && (
                      <div className="text-[10px] font-mono text-[#6e7382] tabular-nums">
                        AI render: {llmRes.report.features.peakDbfs.toFixed(1)} dBFS ·{" "}
                        {llmRes.report.features.activeDurationSec.toFixed(2)}s ·{" "}
                        {Math.round(llmRes.report.features.centroidHz)} Hz
                      </div>
                    )}
                  </div>
                )}

                {/* Live Gate Breakdown */}
                {res ? (
                  <div className="flex flex-col gap-2 pt-2 border-t border-[#e4e6ee]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {res.report.gates.map((g) => (
                          <span
                            key={g.gate}
                            className={`rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold border ${
                              g.skipped
                                ? "bg-white border-[#e4e6ee] text-[#8b90a0]"
                                : g.pass
                                  ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838]"
                                  : "bg-[#fdecec] border-[#f8caca] text-[#b42318]"
                            }`}
                          >
                            {g.gate}: {g.skipped ? "SKIP" : g.pass ? "PASS" : "FAIL"}
                          </span>
                        ))}
                        {res.limits.isLikelyLimit && (
                          <span className="rounded-full bg-[#fff5e5] border border-[#fbe0b5] px-2 py-0.5 text-[10px] font-mono font-semibold text-[#945200]">
                            LIMIT
                          </span>
                        )}
                      </div>

                      {res.report.features && (
                        <span className="text-[11px] font-mono text-[#6e7382] tabular-nums">
                          {res.report.features.peakDbfs.toFixed(1)} dBFS ·{" "}
                          {res.report.features.activeDurationSec.toFixed(2)}s ·{" "}
                          {Math.round(res.report.features.centroidHz)} Hz
                        </span>
                      )}
                    </div>

                    {res.report.gates
                      .filter((g) => !g.pass || (g.gate === "D" && !g.skipped))
                      .map((g) => (
                        <div
                          key={g.gate}
                          className="rounded-xl bg-white border border-[#e4e6ee] p-2.5 text-[11px] font-mono flex flex-col gap-1 tabular-nums"
                        >
                          <div className="flex items-center justify-between text-[#0d0d0f]">
                            <strong>
                              Gate {g.gate} — {g.title}
                            </strong>
                            {g.note && (
                              <span className="text-[#3538cd] text-[10px]">dry/pre-FX</span>
                            )}
                          </div>
                          {g.checks.map((ch) => (
                            <div
                              key={ch.id}
                              className="flex flex-wrap justify-between gap-1 text-[#5c6070]"
                            >
                              <span>
                                <span
                                  className={
                                    ch.pass
                                      ? "text-[#0d6838] font-semibold"
                                      : "text-[#b42318] font-semibold"
                                  }
                                >
                                  {ch.pass ? "OK" : "FAIL"}
                                </span>{" "}
                                {ch.label}
                              </span>
                              <span className="text-[#0d0d0f] font-medium">{ch.measured}</span>
                            </div>
                          ))}
                        </div>
                      ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#e4e6ee] text-[11px] text-[#6e7382]">
                    <span>Click Play or Verify to measure Gates A–D locally.</span>
                    <div className="flex items-center gap-3">
                      {showRecorder && (
                        <button
                          type="button"
                          disabled={Boolean(recordingId)}
                          onClick={() => void handleRecordSingle(c)}
                          className="text-[#ff5303] hover:underline font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {isRecordingThis ? "Running AI…" : "Run AI trace"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void verifySingleCase(c)}
                        className="text-[#0d0d0f] hover:text-[#ff5303] font-semibold cursor-pointer"
                      >
                        Verify now
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </section>

        {/* Evaluation Evidence Hub */}
        <EvalEvidenceSection provider={provider} byokKey={byokKey} useCritic={useCritic} />
      </main>
    </div>
  );
}
