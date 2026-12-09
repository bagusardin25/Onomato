"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StudioPlayer, type PlaybackState } from "@/lib/dsp/player";
import { applyMacros, applyVariation, renderOffline, type Patch } from "@/lib/dsp/runtime";
import {
  runSynthesisLoop,
  type BeforeRefinementSnapshot,
  type BlindCriticSummary,
  type ProviderChoice,
  type RepairTraceStep,
} from "@/lib/pipeline/loop";
import { verifyPatch, type VerifyPipelineResult } from "@/lib/pipeline/verify";
import {
  getCase,
  getSketchFixture,
  LAB_CASES,
  resolveCasePatch,
  type LabCase,
} from "@/lib/presets/catalog";
import { normalizePatch, type AcousticTarget } from "@/lib/schema/patch";
import { decodeShare } from "@/lib/share/url-codec";
import { AppHeader } from "./AppHeader";
import { AudioVisualizer } from "./AudioVisualizer";
import { ExportModal } from "./ExportModal";
import { MacroRack } from "./MacroRack";
import { NodeGraphView } from "./NodeGraphView";
import { PromptBar, type ServerHealthInfo } from "./PromptBar";
import {
  VerificationPanel,
  type LiveLoopStatus,
  type TraceMeta,
} from "./VerificationPanel";
import type { ActiveVocalSketch } from "./VocalSketchRecorder";

const DEFAULT_CASE = LAB_CASES.find((c) => c.id === "vocal-pew") ?? LAB_CASES[0];

function defaultMacros(patch: Patch): Record<string, number> {
  return Object.fromEntries(patch.macros.map((m) => [m.id, m.value]));
}

function buildInitialCase(labCase: LabCase, variant: "preset" | "llm" = "preset") {
  const useRecordedLlm = variant === "llm" && Boolean(labCase.trace?.patch);
  const rawPatch = useRecordedLlm
    ? {
        ...labCase.trace!.patch!,
        sketch: labCase.sketchId ? getSketchFixture(labCase.sketchId).runtimeSketch : null,
      }
    : resolveCasePatch(labCase);
  const norm = normalizePatch(rawPatch);
  const patch = norm.patch!;
  const sketch: ActiveVocalSketch | null = labCase.sketchId
    ? (() => {
        const fx = getSketchFixture(labCase.sketchId);
        return {
          id: fx.id,
          label: fx.label,
          source: fx.source,
          sketch: fx.sketch,
          runtimeSketch: fx.runtimeSketch,
        };
      })()
    : null;
  return {
    patch,
    macros: defaultMacros(patch),
    sketch,
    origin: (useRecordedLlm ? "llm-generated" : labCase.origin) as
      | "hand-authored"
      | "llm-generated",
    declaredTarget: useRecordedLlm
      ? (labCase.trace?.declaredTarget ?? labCase.declaredTarget ?? null)
      : (labCase.declaredTarget ?? null),
    designNotes: useRecordedLlm ? (labCase.trace?.designNotes ?? null) : null,
    trace: labCase.trace?.iterations ?? [],
    traceMeta: labCase.trace
      ? ({
          source: "recorded",
          provider: labCase.trace.provider,
          model: labCase.trace.model,
          recordedAt: labCase.trace.recordedAt,
          totalLatencyMs: labCase.trace.totalLatencyMs,
        } satisfies TraceMeta)
      : null,
    critic: labCase.trace?.critic ?? null,
    llmLimit:
      useRecordedLlm && labCase.trace?.isFundamentalLimit
        ? { isFundamentalLimit: true, reason: labCase.trace.limitReason ?? null }
        : null,
  };
}

export function StudioWorkspace() {
  const initial = useMemo(() => buildInitialCase(DEFAULT_CASE), []);

  const [activeCaseId, setActiveCaseId] = useState<string | null>(DEFAULT_CASE.id);
  const [origin, setOrigin] = useState<"hand-authored" | "llm-generated">(initial.origin);
  const [prompt, setPrompt] = useState<string>(DEFAULT_CASE.prompt);
  const [declaredTarget, setDeclaredTarget] = useState<AcousticTarget | null>(
    initial.declaredTarget,
  );
  const [basePatch, setBasePatch] = useState<Patch>(initial.patch);
  const [macroValues, setMacroValues] = useState<Record<string, number>>(initial.macros);
  const [activeSketch, setActiveSketch] = useState<ActiveVocalSketch | null>(initial.sketch);
  const [voiceFollow, setVoiceFollow] = useState<number>(1);

  const [verifyRes, setVerifyRes] = useState<VerifyPipelineResult | null>(null);
  const [verifying, setVerifying] = useState<boolean>(false);
  const [renderMs, setRenderMs] = useState<number | null>(null);

  const [playback, setPlayback] = useState<PlaybackState>({
    playing: false,
    progress: 0,
    durationSec: initial.patch.durationSec,
  });
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [variationIndex, setVariationIndex] = useState<number | null>(null);
  const [volume, setVolume] = useState<number>(0.75);
  const [hasHeardSound, setHasHeardSound] = useState<boolean>(false);

  const [serverHealth, setServerHealth] = useState<ServerHealthInfo | null>(null);
  const [useCritic, setUseCritic] = useState<boolean>(false);
  const [provider, setProvider] = useState<ProviderChoice>("auto");
  const [byokKey, setByokKey] = useState<string>("");
  const [generating, setGenerating] = useState<boolean>(false);
  const [liveStatus, setLiveStatus] = useState<LiveLoopStatus | null>(null);
  const [apiMessage, setApiMessage] = useState<string | null>(null);
  const [apiMessageKind, setApiMessageKind] = useState<"info" | "warning" | "error" | "success">(
    "info",
  );
  const [repairTrace, setRepairTrace] = useState<RepairTraceStep[]>(initial.trace);
  const [traceMeta, setTraceMeta] = useState<TraceMeta | null>(initial.traceMeta);
  const [criticReport, setCriticReport] = useState<BlindCriticSummary | null>(initial.critic);
  const [beforeRefinement, setBeforeRefinement] = useState<BeforeRefinementSnapshot | null>(null);
  const [llmDesignNotes, setLlmDesignNotes] = useState<string | null>(initial.designNotes);
  const [llmLimit, setLlmLimit] = useState<{
    isFundamentalLimit: boolean;
    reason?: string | null;
  } | null>(initial.llmLimit);

  const [inspectorTab, setInspectorTab] = useState<"verification" | "graph">("verification");
  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);

  const playerRef = useRef<StudioPlayer | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const renderSeqRef = useRef<number>(0);
  const pendingAutoPlayRef = useRef<boolean>(false);
  const abortRef = useRef<AbortController | null>(null);
  const loopActiveRef = useRef<boolean>(false);
  const loopVerifiedSigRef = useRef<{
    basePatch: Patch;
    macroValues: Record<string, number>;
    prompt: string;
    voiceFollow: number;
    activeSketch: ActiveVocalSketch | null;
  } | null>(null);

  const getPlayer = useCallback(() => {
    if (!playerRef.current) {
      playerRef.current = new StudioPlayer();
      playerRef.current.setVolume(volume);
    }
    return playerRef.current;
  }, [volume]);

  const syncAnalyser = useCallback((player: StudioPlayer) => {
    const node = player.getAnalyser();
    if (node) setAnalyser((prev) => (prev === node ? prev : node));
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      playerRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || data.status !== "ok") return;
        setServerHealth({
          anyConfigured: Boolean(data.anyConfigured),
          audioCriticAvailable: Boolean(data.audioCriticAvailable),
          defaultModel: String(data.defaultModel ?? "gemini-3.5-flash-lite"),
          providers: {
            google: Boolean(data.providers?.google),
            openai: Boolean(data.providers?.openai),
            deepseek: Boolean(data.providers?.deepseek),
          },
        });
      })
      .catch(() => {
        // Offline / API disabled: Zero-Key Preset Mode remains fully usable
      });
    return () => {
      active = false;
    };
  }, []);

  const effectivePatch = useMemo<Patch>(() => {
    const sketchRt = activeSketch ? activeSketch.runtimeSketch : null;
    let adapted = basePatch;
    if (sketchRt && sketchRt.durationSec > basePatch.durationSec - 0.15) {
      const targetDur = Math.min(6, Math.max(basePatch.durationSec, sketchRt.durationSec + 0.35));
      adapted = {
        ...basePatch,
        durationSec: targetDur,
        nodes: basePatch.nodes.map((n) => {
          if (
            (n.type === "oscillator" || n.type === "fm_operator" || n.type === "noise") &&
            n.durationSec < sketchRt.durationSec
          ) {
            return { ...n, durationSec: Math.min(targetDur, sketchRt.durationSec + 0.1) };
          }
          if (n.type === "gain_envelope" && n.holdSec > 0.5 && n.holdSec < sketchRt.durationSec) {
            return { ...n, holdSec: Math.min(targetDur - 0.1, sketchRt.durationSec) };
          }
          return n;
        }),
      };
    }
    const withSketch: Patch = {
      ...adapted,
      sketch: sketchRt,
    };
    return applyMacros(withSketch, macroValues);
  }, [basePatch, activeSketch, macroValues]);

  // Restore from URL hash (#patch=...) or ?case=<id>(&variant=llm)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const applyFromLocation = () => {
      if (window.location.hash.startsWith("#patch=")) {
        const decoded = decodeShare(window.location.hash);
        if (decoded) {
          const norm = normalizePatch(decoded.patch);
          if (norm.patch) {
            loopVerifiedSigRef.current = null;
            setActiveCaseId(null);
            setOrigin("hand-authored");
            setPrompt(decoded.prompt);
            setBasePatch(norm.patch);
            setMacroValues(decoded.macros ?? defaultMacros(norm.patch));
            setVoiceFollow(decoded.voiceFollow ?? 1);
            setDeclaredTarget(null);
            setLlmDesignNotes(null);
            setLlmLimit(null);
            setRepairTrace([]);
            setTraceMeta(null);
            setCriticReport(null);
            setBeforeRefinement(null);
            if (norm.patch.sketch) {
              const rt = norm.patch.sketch;
              setActiveSketch({
                label: "Shared vocal sketch",
                source: "synthetic-stand-in",
                runtimeSketch: rt,
                sketch: {
                  durationSec: rt.durationSec,
                  hopSec: rt.hopSec,
                  envelopeDb: rt.envelope.map((v) => (v > 0 ? 20 * Math.log10(v) : -60)),
                  pitchCents: rt.pitchCents,
                  pitchConfidence: rt.pitchCents.map((c) => (c === null ? 0 : 0.9)),
                  voicedRatio:
                    rt.pitchCents.filter((c) => c !== null).length /
                    Math.max(1, rt.pitchCents.length),
                  medianPitchHz: null,
                  centroidHz: rt.centroidCents.map(() => 1000),
                  onsetsSec: rt.onsetsSec,
                },
              });
            } else {
              setActiveSketch(null);
            }
            return;
          }
        }
      }
      const params = new URLSearchParams(window.location.search);
      const caseId = params.get("case");
      const variant = params.get("variant") === "llm" ? "llm" : "preset";
      if (caseId) {
        const found = getCase(caseId);
        if (found) {
          const built = buildInitialCase(found, variant);
          loopVerifiedSigRef.current = null;
          setActiveCaseId(found.id);
          setOrigin(built.origin);
          setPrompt(found.prompt);
          setDeclaredTarget(built.declaredTarget);
          setBasePatch(built.patch);
          setMacroValues(built.macros);
          setActiveSketch(built.sketch);
          setVoiceFollow(1);
          setLlmDesignNotes(built.designNotes);
          setLlmLimit(built.llmLimit);
          setRepairTrace(built.trace);
          setTraceMeta(built.traceMeta);
          setCriticReport(built.critic);
          setBeforeRefinement(null);
        }
      }
    };

    const raf = requestAnimationFrame(applyFromLocation);
    window.addEventListener("hashchange", applyFromLocation);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("hashchange", applyFromLocation);
    };
  }, []);

  // Re-render and verify deterministically whenever effectivePatch, voiceFollow, or prompt changes
  useEffect(() => {
    if (loopActiveRef.current) return;
    const sig = loopVerifiedSigRef.current;
    if (
      sig &&
      sig.basePatch === basePatch &&
      sig.macroValues === macroValues &&
      sig.prompt === prompt &&
      sig.voiceFollow === voiceFollow &&
      sig.activeSketch === activeSketch
    ) {
      return;
    }

    const seq = ++renderSeqRef.current;
    const timer = setTimeout(async () => {
      if (loopActiveRef.current) return;
      setVerifying(true);
      const t0 = performance.now();
      try {
        const res = await verifyPatch(effectivePatch, {
          prompt,
          declaredTarget,
          voiceFollow,
        });
        if (renderSeqRef.current !== seq || loopActiveRef.current) return;
        const dt = performance.now() - t0;
        setRenderMs(dt);
        setVerifyRes(res);
        if (pendingAutoPlayRef.current && res.buffer) {
          pendingAutoPlayRef.current = false;
          setHasHeardSound(true);
          const player = getPlayer();
          void player.playBuffer(res.buffer, setPlayback);
          syncAnalyser(player);
        }
      } finally {
        if (renderSeqRef.current === seq) setVerifying(false);
      }
    }, 35);

    return () => clearTimeout(timer);
  }, [
    effectivePatch,
    basePatch,
    macroValues,
    activeSketch,
    prompt,
    declaredTarget,
    voiceFollow,
    getPlayer,
    syncAnalyser,
  ]);

  const handlePlay = useCallback(() => {
    const player = getPlayer();
    if (playback.playing) {
      player.stop(true);
      setVariationIndex(null);
      setPlayback((p) => ({ ...p, playing: false, progress: 0 }));
      return;
    }
    if (!verifyRes?.buffer) return;
    setHasHeardSound(true);
    setVariationIndex(null);
    void player.playBuffer(verifyRes.buffer, setPlayback);
    syncAnalyser(player);
  }, [getPlayer, playback.playing, syncAnalyser, verifyRes]);

  const handlePlayBeforeRefinement = useCallback(() => {
    if (!beforeRefinement?.buffer) return;
    const player = getPlayer();
    player.stop(true);
    setHasHeardSound(true);
    setVariationIndex(null);
    void player.playBuffer(beforeRefinement.buffer, setPlayback);
    syncAnalyser(player);
  }, [beforeRefinement, getPlayer, syncAnalyser]);

  const handlePlayAfterRefinement = useCallback(() => {
    if (!verifyRes?.buffer) return;
    const player = getPlayer();
    player.stop(true);
    setHasHeardSound(true);
    setVariationIndex(null);
    void player.playBuffer(verifyRes.buffer, setPlayback);
    syncAnalyser(player);
  }, [getPlayer, syncAnalyser, verifyRes]);

  const handlePlayVariations = useCallback(async () => {
    const player = getPlayer();
    player.stop(true);
    setHasHeardSound(true);
    const baseSeed = Math.floor(Date.now() % 100000);
    const buffers: AudioBuffer[] = [];
    for (let i = 0; i < 5; i++) {
      const varied = applyVariation(effectivePatch, baseSeed + i * 7919, 1);
      buffers.push(await renderOffline(varied, { voiceFollow }));
    }
    await player.playSequence(buffers, {
      gapMs: 140,
      onItemStart: (idx) => {
        setVariationIndex(idx);
        syncAnalyser(player);
      },
      onProgress: setPlayback,
      onComplete: () => setVariationIndex(null),
    });
  }, [effectivePatch, getPlayer, syncAnalyser, voiceFollow]);

  const handlePlayLocalPcm = useCallback(
    async (samples: Float32Array, sampleRate: number) => {
      const player = getPlayer();
      const ctx = await player.resume();
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      buf.getChannelData(0).set(samples);
      setHasHeardSound(true);
      await player.playBuffer(buf, setPlayback);
    },
    [getPlayer],
  );

  const handleSelectPreset = useCallback((caseId: string, variant: "preset" | "llm" = "preset") => {
    const found = getCase(caseId);
    if (!found) return;
    abortRef.current?.abort();
    loopActiveRef.current = false;
    loopVerifiedSigRef.current = null;
    setGenerating(false);
    setLiveStatus(null);
    playerRef.current?.stop(true);
    setVariationIndex(null);
    setApiMessage(null);
    const built = buildInitialCase(found, variant);
    setActiveCaseId(found.id);
    setOrigin(built.origin);
    setPrompt(found.prompt);
    setDeclaredTarget(built.declaredTarget);
    setBasePatch(built.patch);
    setMacroValues(built.macros);
    setActiveSketch(built.sketch);
    setVoiceFollow(1);
    setLlmDesignNotes(built.designNotes);
    setLlmLimit(built.llmLimit);
    setRepairTrace(built.trace);
    setTraceMeta(built.traceMeta);
    setCriticReport(built.critic);
    setBeforeRefinement(null);
    pendingAutoPlayRef.current = true;
  }, []);

  const handleSelectSketch = useCallback(
    (sketch: ActiveVocalSketch | null, autoPresetCaseId?: string) => {
      if (autoPresetCaseId) {
        handleSelectPreset(autoPresetCaseId);
        return;
      }
      loopVerifiedSigRef.current = null;
      setActiveSketch(sketch);
      if (sketch) {
        setVoiceFollow(1);
        if (!basePatch.bindings.length) {
          const pewCase = getCase("vocal-pew");
          if (pewCase) {
            const norm = normalizePatch(pewCase.patch);
            if (norm.patch) {
              setBasePatch(norm.patch);
              setMacroValues(defaultMacros(norm.patch));
              if (!prompt.trim()) setPrompt(pewCase.prompt);
            }
          }
        }
        pendingAutoPlayRef.current = true;
      }
    },
    [basePatch.bindings.length, handleSelectPreset, prompt],
  );

  const handleCancelGenerate = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleGenerate = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const player = getPlayer();
    player.stop(true);
    void player.resume().catch(() => {});

    const prevState = {
      basePatch,
      macroValues,
      verifyRes,
      repairTrace,
      traceMeta,
      criticReport,
      beforeRefinement,
    };

    loopActiveRef.current = true;
    loopVerifiedSigRef.current = null;
    setGenerating(true);
    setInspectorTab("verification");
    setApiMessage(null);
    setRepairTrace([]);
    setTraceMeta(null);
    setCriticReport(null);
    setBeforeRefinement(null);
    setLiveStatus({
      stage: "generating",
      message: "Starting synthesis pipeline…",
      iteration: 1,
      maxRepairs: 3,
    });

    try {
      const res = await runSynthesisLoop({
        prompt,
        sketch: activeSketch?.sketch ?? null,
        runtimeSketch: activeSketch?.runtimeSketch ?? null,
        provider,
        byokKey,
        useCritic,
        voiceFollow,
        maxRepairs: 3,
        signal: controller.signal,
        onProgress: (ev) => {
          if (abortRef.current !== controller) return;
          setLiveStatus({
            stage: ev.stage,
            message: ev.message,
            iteration: ev.iteration,
            maxRepairs: ev.maxRepairs,
          });
          if (ev.trace.length > 0) setRepairTrace(ev.trace);
          if (ev.latestVerify) setVerifyRes(ev.latestVerify);
          if (ev.latestPatch) {
            setBasePatch(ev.latestPatch);
            setMacroValues(defaultMacros(ev.latestPatch));
          }
          if (ev.critic !== undefined) setCriticReport(ev.critic);
        },
      });

      if (abortRef.current !== controller) return;

      if (!res.ok) {
        setBasePatch(prevState.basePatch);
        setMacroValues(prevState.macroValues);
        setVerifyRes(prevState.verifyRes);
        setRepairTrace(prevState.repairTrace);
        setTraceMeta(prevState.traceMeta);
        setCriticReport(prevState.criticReport);
        setBeforeRefinement(prevState.beforeRefinement);
        setLiveStatus(null);
        if (res.code === "ABORTED") {
          setApiMessageKind("info");
          setApiMessage("Synthesis cancelled. Your previous patch stays loaded.");
        } else if (res.code === "NO_API_KEY" || res.zeroKeyFallback) {
          setApiMessageKind("warning");
          setApiMessage(res.error);
        } else {
          setApiMessageKind("error");
          setApiMessage(res.error);
        }
        return;
      }

      const finalMacros = defaultMacros(res.patch);
      loopVerifiedSigRef.current = {
        basePatch: res.patch,
        macroValues: finalMacros,
        prompt,
        voiceFollow,
        activeSketch,
      };

      setActiveCaseId(null);
      setOrigin("llm-generated");
      setDeclaredTarget(res.acousticTarget);
      setBasePatch(res.patch);
      setMacroValues(finalMacros);
      setVerifyRes(res.verifyResult);
      setRenderMs(res.trace[res.trace.length - 1]?.verifyMs ?? null);
      setLlmDesignNotes(res.designNotes || null);
      setLlmLimit(
        res.isFundamentalLimit
          ? { isFundamentalLimit: true, reason: res.limitReason }
          : null,
      );
      setRepairTrace(res.trace);
      setTraceMeta({
        source: "live",
        provider: res.provider,
        model: res.modelId,
        totalLatencyMs: res.totalLatencyMs,
      });
      setCriticReport(res.critic);
      setBeforeRefinement(res.beforeRefinement);
      setLiveStatus(null);

      if (res.warning) {
        setApiMessageKind("warning");
        setApiMessage(res.warning);
      } else if (res.verifyResult.report.pass) {
        setApiMessageKind("success");
        setApiMessage(
          `Synthesized & verified with ${res.modelId} in ${res.trace.length} iteration${res.trace.length === 1 ? "" : "s"} (${(res.totalLatencyMs / 1000).toFixed(1)}s).`,
        );
      } else {
        setApiMessageKind("warning");
        setApiMessage(
          `Finished ${res.trace.length} iterations with ${res.modelId}; inspect gate details below.`,
        );
      }

      if (res.verifyResult.buffer) {
        setHasHeardSound(true);
        void player.playBuffer(res.verifyResult.buffer, setPlayback);
        syncAnalyser(player);
      }
    } finally {
      if (abortRef.current === controller) {
        loopActiveRef.current = false;
        setGenerating(false);
        setLiveStatus(null);
      }
    }
  }, [
    activeSketch,
    basePatch,
    beforeRefinement,
    byokKey,
    criticReport,
    getPlayer,
    macroValues,
    prompt,
    provider,
    repairTrace,
    syncAnalyser,
    traceMeta,
    useCritic,
    verifyRes,
    voiceFollow,
  ]);

  // Keyboard shortcuts (PLAN §7): Space plays ONLY when focus is not in a text input/control
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const inField =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (inField) return;

      if (e.key === "?" && !exportOpen) {
        e.preventDefault();
        setHelpOpen((h) => !h);
        return;
      }
      if (e.key === "Escape") {
        if (helpOpen) setHelpOpen(false);
        else if (!exportOpen) {
          playerRef.current?.stop(true);
          setVariationIndex(null);
          setPlayback((p) => ({ ...p, playing: false, progress: 0 }));
        }
        return;
      }
      if (e.code === "Space" && !exportOpen && !helpOpen) {
        if (tag === "BUTTON" || tag === "A" || target?.getAttribute("role") === "slider") return;
        e.preventDefault();
        handlePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exportOpen, helpOpen, handlePlay]);

  const gateD = verifyRes?.report.gates.find((g) => g.gate === "D") ?? null;
  const activeCase = activeCaseId ? getCase(activeCaseId) : null;
  const activeNotes =
    origin === "llm-generated" ? (llmDesignNotes ?? activeCase?.notes) : activeCase?.notes;

  const isKnownLimit = Boolean(verifyRes?.limits.isLikelyLimit || llmLimit?.isFundamentalLimit);
  const stageStatusBadge = useMemo(() => {
    if (verifying) return { label: "Verifying…", tone: "verifying" as const };
    if (!verifyRes) return null;
    if (isKnownLimit) return { label: "Known Limit", tone: "limit" as const };
    const activeGates = verifyRes.report.gates.filter((g) => !g.skipped);
    const passedGates = activeGates.filter((g) => g.pass).length;
    if (verifyRes.report.pass) {
      return {
        label: `Verified · ${passedGates}/${activeGates.length}`,
        tone: "pass" as const,
      };
    }
    return {
      label: `Gate Fail · ${passedGates}/${activeGates.length}`,
      tone: "fail" as const,
    };
  }, [isKnownLimit, verifyRes, verifying]);

  const inspectorDotColor = isKnownLimit
    ? "bg-[#d97706]"
    : verifyRes?.report.pass
      ? "bg-[#16a34a]"
      : verifyRes
        ? "bg-[#dc2626]"
        : "bg-[#9ca3af]";

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <AppHeader
        active="studio"
        skipLabel="Skip to studio"
        actions={
          <>
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              className="rounded-full bg-[#0d0d0f] hover:bg-[#24242a] text-white font-semibold text-xs px-4 py-2 transition-colors cursor-pointer"
            >
              Export
            </button>
            <button
              type="button"
              onClick={() => setHelpOpen((h) => !h)}
              aria-expanded={helpOpen}
              aria-label="Keyboard shortcuts help"
              className={`h-8 w-8 rounded-full border text-xs font-mono font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                helpOpen
                  ? "border-[#0d0d0f] bg-[#0d0d0f] text-white"
                  : "border-[#e4e6ee] hover:border-[#0d0d0f] text-[#5c6070] hover:text-[#0d0d0f]"
              }`}
            >
              ?
            </button>
          </>
        }
      />

      {/* Keyboard Shortcuts Popover */}
      {helpOpen && (
        <div
          role="dialog"
          aria-label="Keyboard shortcuts"
          className="sticky top-16 z-20 mx-auto max-w-6xl w-full px-4 sm:px-6 pt-3"
        >
          <div className="bg-white border border-[#0d0d0f]/15 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[#4f5361]">
              <span>
                <kbd className="rounded-md bg-[#f4f5f9] border border-[#e4e6ee] px-1.5 py-0.5 font-mono text-[11px] text-[#0d0d0f]">
                  Space
                </kbd>{" "}
                Play / Stop
              </span>
              <span>
                <kbd className="rounded-md bg-[#f4f5f9] border border-[#e4e6ee] px-1.5 py-0.5 font-mono text-[11px] text-[#0d0d0f]">
                  ↑ ↓ ← →
                </kbd>{" "}
                Fine knob (±2%)
              </span>
              <span>
                <kbd className="rounded-md bg-[#f4f5f9] border border-[#e4e6ee] px-1.5 py-0.5 font-mono text-[11px] text-[#0d0d0f]">
                  PgUp / PgDn
                </kbd>{" "}
                Coarse (±10%)
              </span>
              <span>
                <kbd className="rounded-md bg-[#f4f5f9] border border-[#e4e6ee] px-1.5 py-0.5 font-mono text-[11px] text-[#0d0d0f]">
                  Home / End
                </kbd>{" "}
                0% / 100%
              </span>
              <span>
                <kbd className="rounded-md bg-[#f4f5f9] border border-[#e4e6ee] px-1.5 py-0.5 font-mono text-[11px] text-[#0d0d0f]">
                  Esc
                </kbd>{" "}
                Stop / Close
              </span>
            </div>
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              className="text-xs font-semibold text-[#0d0d0f] hover:text-[#ff5303] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}

      <main
        id="main-content"
        className="mx-auto max-w-6xl w-full px-4 sm:px-6 pt-6 pb-12 flex flex-col gap-5 flex-1"
      >
        {/* Minimal Editorial Title Strip */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#ff5303] mb-1">
              Vocal Imitation → Web Audio Synth
            </p>
            <h1 className="text-2xl sm:text-[30px] font-extrabold tracking-[-0.03em] leading-[1.1] text-[#0d0d0f]">
              Make the sound with your mouth. Shape it with words.
            </h1>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f4f5f9] px-3 py-1 text-[11px] font-medium text-[#4f5361]">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                serverHealth?.anyConfigured ? "bg-[#16a34a]" : "bg-[#0d0d0f]"
              }`}
            />
            {serverHealth?.anyConfigured
              ? `AI Ready (${serverHealth.defaultModel}) · Zero-Key Presets`
              : "Zero-Key Mode · Runs Locally"}
          </span>
        </div>

        {/* BAND 1: Unified Sound Composer (Voice + Prompt + Presets) */}
        <PromptBar
          prompt={prompt}
          onPromptChange={setPrompt}
          activeSketch={activeSketch}
          onSelectSketch={handleSelectSketch}
          onPlayLocalPcm={handlePlayLocalPcm}
          activeCaseId={activeCaseId}
          onSelectPreset={(id) => handleSelectPreset(id, "preset")}
          onGenerate={handleGenerate}
          onCancelGenerate={handleCancelGenerate}
          generating={generating}
          useCritic={useCritic}
          onUseCriticChange={setUseCritic}
          provider={provider}
          onProviderChange={setProvider}
          byokKey={byokKey}
          onByokKeyChange={setByokKey}
          serverHealth={serverHealth}
          liveStatusMessage={liveStatus?.message ?? null}
          apiMessage={apiMessage}
          apiMessageKind={apiMessageKind}
        />

        {/* BAND 2: High-Contrast Ink-Black Instrument Stage (Mews Focal Block) */}
        <AudioVisualizer
          patchName={effectivePatch.name}
          origin={origin}
          durationSec={effectivePatch.durationSec}
          notes={activeNotes}
          canPlay={Boolean(verifyRes?.buffer)}
          onPlay={handlePlay}
          hasHeardSound={hasHeardSound}
          volume={volume}
          onVolumeChange={(v) => {
            setVolume(v);
            playerRef.current?.setVolume(v);
          }}
          onPlayVariations={handlePlayVariations}
          variationIndex={variationIndex}
          statusBadge={stageStatusBadge}
          onStatusClick={() => {
            setInspectorTab("verification");
            inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }}
          channels={verifyRes?.channels ?? null}
          dryChannels={verifyRes?.dryChannels ?? null}
          sampleRate={verifyRes?.report.features?.sampleRate ?? 44100}
          features={verifyRes?.report.features ?? null}
          sketch={activeSketch?.runtimeSketch ?? null}
          gateD={gateD}
          analyser={analyser}
          playing={playback.playing}
          progress={playback.progress}
        />

        {/* BAND 3: Clean 2-Column Workspace (Sound Controls + Tabbed Inspector) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7">
            <MacroRack
              macros={basePatch.macros}
              values={macroValues}
              onChange={(id, v) => {
                loopVerifiedSigRef.current = null;
                setMacroValues((prev) => ({ ...prev, [id]: v }));
              }}
              onCommit={() => {
                pendingAutoPlayRef.current = true;
              }}
              hasSketch={Boolean(activeSketch)}
              voiceFollow={voiceFollow}
              onVoiceFollowChange={(v) => {
                loopVerifiedSigRef.current = null;
                setVoiceFollow(v);
              }}
              onReset={() => {
                loopVerifiedSigRef.current = null;
                setMacroValues(defaultMacros(basePatch));
                setVoiceFollow(1);
                pendingAutoPlayRef.current = true;
              }}
              renderMs={renderMs}
            />
          </div>

          <section
            ref={inspectorRef}
            aria-label="Verification and signal graph inspector"
            className="lg:col-span-5 editorial-card p-5 sm:p-6 flex flex-col gap-4"
          >
            {/* Clean Segmented Pill Tab Switcher */}
            <div className="flex items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Inspector views"
                className="inline-flex rounded-full bg-[#e6e8f0] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === "verification"}
                  onClick={() => setInspectorTab("verification")}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    inspectorTab === "verification"
                      ? "bg-white text-[#0d0d0f]"
                      : "text-[#5c6070] hover:text-[#0d0d0f]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${inspectorDotColor}`}
                  />
                  <span>Verification</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === "graph"}
                  onClick={() => setInspectorTab("graph")}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    inspectorTab === "graph"
                      ? "bg-white text-[#0d0d0f]"
                      : "text-[#5c6070] hover:text-[#0d0d0f]"
                  }`}
                >
                  <span>Signal Graph</span>
                  <span className="font-mono text-[10px] text-[#8b90a0]">
                    {effectivePatch.nodes.length}
                  </span>
                </button>
              </div>
            </div>

            {inspectorTab === "verification" ? (
              <VerificationPanel
                report={verifyRes?.report ?? null}
                limits={verifyRes?.limits ?? null}
                llmLimit={llmLimit}
                verifying={verifying}
                liveStatus={liveStatus}
                repairTrace={repairTrace}
                traceMeta={traceMeta}
                critic={criticReport}
                beforeRefinement={beforeRefinement}
                onPlayBeforeRefinement={handlePlayBeforeRefinement}
                onPlayAfterRefinement={handlePlayAfterRefinement}
              />
            ) : (
              <NodeGraphView patch={effectivePatch} />
            )}
          </section>
        </div>
      </main>

      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        patch={effectivePatch}
        prompt={prompt}
        macros={macroValues}
        voiceFollow={voiceFollow}
        channels={verifyRes?.channels ?? null}
        sampleRate={verifyRes?.report.features?.sampleRate ?? 44100}
      />
    </div>
  );
}
