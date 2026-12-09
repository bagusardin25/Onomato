"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StudioPlayer } from "@/lib/dsp/player";
import { renderOffline, type RuntimeSketch } from "@/lib/dsp/runtime";
import {
  BLIND_ID_ITEMS,
  getListeningProtocolMeta,
  resolveListeningPatch,
  RHYTHM_PAIR_ITEMS,
  shuffledOptions,
} from "@/lib/eval/listening-config";
import { getSketchFixture } from "@/lib/presets/catalog";
import { normalizePatch } from "@/lib/schema/patch";
import { AppHeader } from "./AppHeader";

type RhythmRating = "yes" | "partly" | "no";

/** Render a neutral reference tone/click guide from a RuntimeSketch so listeners hear the exact rhythm & pitch contour. */
async function renderContourGuide(sketch: RuntimeSketch): Promise<AudioBuffer> {
  const sr = 44100;
  const dur = Math.max(0.2, sketch.durationSec);
  const ctx = new OfflineAudioContext(1, Math.ceil(dur * sr), sr);

  const hasPitch = sketch.pitchCents.some((c) => c !== null);
  const osc = ctx.createOscillator();
  osc.type = hasPitch ? "triangle" : "sine";
  osc.frequency.value = hasPitch ? 320 : 220;

  if (hasPitch && sketch.pitchCents.length >= 2) {
    const cents = new Float32Array(sketch.pitchCents.length);
    for (let i = 0; i < cents.length; i++) cents[i] = sketch.pitchCents[i] ?? 0;
    osc.detune.setValueCurveAtTime(cents, 0, dur);
  }

  const envGain = ctx.createGain();
  if (sketch.envelope.length >= 2) {
    const curve = new Float32Array(sketch.envelope.length);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.max(0, sketch.envelope[i]) * 0.42;
    envGain.gain.setValueCurveAtTime(curve, 0, dur);
  } else {
    envGain.gain.value = 0.25;
  }

  osc.connect(envGain);
  envGain.connect(ctx.destination);
  osc.start(0);
  osc.stop(dur);

  for (const t of sketch.onsetsSec) {
    if (t >= dur) continue;
    const tick = ctx.createOscillator();
    tick.type = "sine";
    tick.frequency.value = 1100;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0005, Math.min(dur, t + 0.03));
    tick.connect(g);
    g.connect(ctx.destination);
    tick.start(t);
    tick.stop(Math.min(dur, t + 0.032));
  }

  return ctx.startRendering();
}

export function ListeningTestView() {
  const [sessionSeed, setSessionSeed] = useState<number>(20261209);
  const [participantId, setParticipantId] = useState<string>("listener-anon");
  const [idAnswers, setIdAnswers] = useState<Record<string, string>>({});
  const [rhythmAnswers, setRhythmAnswers] = useState<Record<string, RhythmRating>>({});
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const playerRef = useRef<StudioPlayer | null>(null);
  const bufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());

  const getPlayer = useCallback(() => {
    if (!playerRef.current) playerRef.current = new StudioPlayer();
    return playerRef.current;
  }, []);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const rand = Math.floor(Math.random() * 1e9);
      setSessionSeed(rand);
      setParticipantId(`p-${rand.toString(36).slice(0, 6)}`);
    });
    return () => {
      cancelAnimationFrame(raf);
      playerRef.current?.dispose();
    };
  }, []);

  const optionsByQuestion = useMemo(() => {
    const map: Record<string, string[]> = {};
    BLIND_ID_ITEMS.forEach((item, idx) => {
      map[item.id] = shuffledOptions(item, sessionSeed + idx * 7919);
    });
    return map;
  }, [sessionSeed]);

  const playCaseSound = useCallback(
    async (key: string, caseId: string) => {
      const player = getPlayer();
      if (playingKey === key) {
        player.stop(true);
        setPlayingKey(null);
        return;
      }
      let buf = bufferCacheRef.current.get(key);
      if (!buf) {
        const resolved = resolveListeningPatch(caseId);
        if (!resolved) return;
        const norm = normalizePatch(resolved.patch);
        if (!norm.patch) return;
        buf = await renderOffline(norm.patch);
        bufferCacheRef.current.set(key, buf);
      }
      setPlayingKey(key);
      await player.playBuffer(buf);
      setPlayingKey((cur) => (cur === key ? null : cur));
    },
    [getPlayer, playingKey],
  );

  const playGuideSound = useCallback(
    async (key: string, sketchId: "pew" | "beatbox" | "whisper") => {
      const player = getPlayer();
      if (playingKey === key) {
        player.stop(true);
        setPlayingKey(null);
        return;
      }
      let buf = bufferCacheRef.current.get(key);
      if (!buf) {
        const fx = getSketchFixture(sketchId);
        buf = await renderContourGuide(fx.runtimeSketch);
        bufferCacheRef.current.set(key, buf);
      }
      setPlayingKey(key);
      await player.playBuffer(buf);
      setPlayingKey((cur) => (cur === key ? null : cur));
    },
    [getPlayer, playingKey],
  );

  const answeredIdCount = Object.keys(idAnswers).length;
  const answeredRhythmCount = Object.keys(rhythmAnswers).length;
  const totalQuestions = BLIND_ID_ITEMS.length + RHYTHM_PAIR_ITEMS.length;
  const answeredTotal = answeredIdCount + answeredRhythmCount;
  const allComplete =
    answeredIdCount === BLIND_ID_ITEMS.length &&
    answeredRhythmCount === RHYTHM_PAIR_ITEMS.length;

  const protocolMeta = useMemo(() => getListeningProtocolMeta(), []);

  const tallyPayload = useMemo(() => {
    if (!submittedAt) return null;
    const task1Details = BLIND_ID_ITEMS.map((item) => ({
      id: item.id,
      caseId: item.caseId,
      category: item.category,
      selected: idAnswers[item.id] ?? "",
      correct: idAnswers[item.id] === item.correctPrompt,
    }));
    const correctCount = task1Details.filter((d) => d.correct).length;
    const task2Details = RHYTHM_PAIR_ITEMS.map((pair) => ({
      id: pair.id,
      caseId: pair.caseId,
      sketchId: pair.sketchId,
      rating: (rhythmAnswers[pair.id] ?? "no") as RhythmRating,
    }));
    const counts = {
      yes: task2Details.filter((d) => d.rating === "yes").length,
      partly: task2Details.filter((d) => d.rating === "partly").length,
      no: task2Details.filter((d) => d.rating === "no").length,
    };
    return {
      protocolVersion: protocolMeta.version,
      participantId,
      completedAt: submittedAt,
      task1: {
        correct: correctCount,
        total: BLIND_ID_ITEMS.length,
        accuracy: Number((correctCount / BLIND_ID_ITEMS.length).toFixed(3)),
        chanceBaseline: 0.25,
        answers: task1Details,
      },
      task2: {
        ...counts,
        total: RHYTHM_PAIR_ITEMS.length,
        answers: task2Details,
      },
    };
  }, [submittedAt, idAnswers, rhythmAnswers, participantId, protocolMeta.version]);

  const handleCopyTally = async () => {
    if (!tallyPayload) return;
    await navigator.clipboard.writeText(JSON.stringify(tallyPayload, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadTally = () => {
    if (!tallyPayload) return;
    const blob = new Blob([JSON.stringify(tallyPayload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `onomato-listening-${participantId}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <AppHeader
        active="listen"
        skipLabel="Skip to listening test"
        maxWidthClass="max-w-5xl"
        actions={
          <span className="rounded-full bg-[#f4f5f9] px-3 py-1.5 text-xs font-mono text-[#4f5361] tabular-nums">
            {answeredTotal}/{totalQuestions} answered
          </span>
        }
      />

      <main
        id="main-content"
        className="mx-auto max-w-5xl w-full px-4 sm:px-6 pt-8 pb-14 flex flex-col gap-7 flex-1"
      >
        {/* Clean Editorial Intro */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#ff5303]">
              Scientific Evaluation · Zero Login
            </p>
            <span className="rounded-full bg-[#f4f5f9] px-3 py-1 font-mono text-[11px] text-[#5c6070]">
              {protocolMeta.version} · Session {participantId}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-[-0.03em] leading-[1.1] text-[#0d0d0f]">
            Blind Human Listening Test
          </h1>
          <p className="text-sm text-[#5c6070] leading-relaxed max-w-2xl">
            Every sound is synthesized live in your browser from Onomato’s verified Web Audio
            runtime. Choices are shuffled per session and stay blind until you submit, then you can
            copy an anonymous JSON tally for{" "}
            <code className="text-[#0d0d0f]">eval/listening-test.json</code>.
          </p>
        </div>

        {/* Part 1: 10 Blind Sound IDs */}
        <section aria-label="Task 1: Blind sound identification" className="flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-[#eceef5] pb-2.5">
            <h2 className="text-base font-bold tracking-tight text-[#0d0d0f]">
              Part 1 — Blind Sound Identification
              <span className="ml-2 text-xs font-normal text-[#6e7382]">
                (4-choice · 25% random chance)
              </span>
            </h2>
            <span className="text-xs font-mono text-[#6e7382] tabular-nums">
              {answeredIdCount}/{BLIND_ID_ITEMS.length}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {BLIND_ID_ITEMS.map((item, idx) => {
              const playKey = `id-${item.id}`;
              const isPlaying = playingKey === playKey;
              const selected = idAnswers[item.id];
              const options = optionsByQuestion[item.id] ?? [];
              const revealed = Boolean(submittedAt);
              const isCorrect = selected === item.correctPrompt;

              return (
                <fieldset
                  key={item.id}
                  className="editorial-card p-5 flex flex-col gap-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <legend className="text-xs font-mono font-semibold text-[#0d0d0f]">
                      Sound #{String(idx + 1).padStart(2, "0")}
                    </legend>
                    <button
                      type="button"
                      onClick={() => void playCaseSound(playKey, item.caseId)}
                      className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                        isPlaying
                          ? "bg-[#0d0d0f] text-white"
                          : "bg-[#ff5303] hover:bg-[#e54700] text-white"
                      }`}
                    >
                      {isPlaying ? "■ Stop" : "▶ Play Sound"}
                    </button>
                  </div>

                  <div className="flex flex-col gap-2">
                    {options.map((opt, optIdx) => {
                      const letter = String.fromCharCode(65 + optIdx);
                      const checked = selected === opt;
                      const showRight = revealed && opt === item.correctPrompt;
                      const showWrong = revealed && checked && !isCorrect;
                      return (
                        <label
                          key={opt}
                          className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs transition-colors cursor-pointer ${
                            showRight
                              ? "bg-[#e6f8ee] border-[#bcecd2] text-[#0d6838] font-semibold"
                              : showWrong
                                ? "bg-[#fdecec] border-[#f8caca] text-[#b42318]"
                                : checked
                                  ? "bg-[#0d0d0f] border-[#0d0d0f] text-white font-medium"
                                  : "bg-white hover:border-[#0d0d0f]/35 border-[#e4e6ee] text-[#373a45]"
                          }`}
                        >
                          <input
                            type="radio"
                            name={item.id}
                            value={opt}
                            checked={checked}
                            disabled={revealed}
                            onChange={() =>
                              setIdAnswers((prev) => ({ ...prev, [item.id]: opt }))
                            }
                            className="mt-0.5 accent-[#ff5303] cursor-pointer"
                          />
                          <span>
                            <strong
                              className={`font-mono mr-1.5 ${
                                checked && !revealed ? "text-zinc-400" : "text-[#8b90a0]"
                              }`}
                            >
                              {letter}.
                            </strong>
                            {opt}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </div>
        </section>

        {/* Part 2: 3 Vocal Sketch Rhythm Match Pairs */}
        <section aria-label="Task 2: Vocal sketch rhythm match" className="flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-[#eceef5] pb-2.5">
            <h2 className="text-base font-bold tracking-tight text-[#0d0d0f]">
              Part 2 — Vocal Sketch Rhythm Follow
              <span className="ml-2 text-xs font-normal text-[#6e7382]">(3 pairs)</span>
            </h2>
            <span className="text-xs font-mono text-[#6e7382] tabular-nums">
              {answeredRhythmCount}/{RHYTHM_PAIR_ITEMS.length}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {RHYTHM_PAIR_ITEMS.map((pair, idx) => {
              const guideKey = `guide-${pair.id}`;
              const outKey = `out-${pair.id}`;
              const selected = rhythmAnswers[pair.id];
              const revealed = Boolean(submittedAt);
              return (
                <fieldset key={pair.id} className="editorial-card p-5 flex flex-col gap-3.5">
                  <div>
                    <legend className="text-xs font-mono font-semibold text-[#0d0d0f]">
                      Pair #{idx + 1} — {pair.imitationLabel}
                    </legend>
                    <p className="text-xs text-[#5c6070] mt-1">
                      Timbre: <span className="text-[#0d0d0f] font-medium">“{pair.prompt}”</span>
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => void playGuideSound(guideKey, pair.sketchId)}
                      className={`rounded-full border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                        playingKey === guideKey
                          ? "bg-[#ff5303] text-white border-[#ff5303]"
                          : "bg-white hover:border-[#ff5303] border-[#e4e6ee] text-[#0d0d0f]"
                      }`}
                    >
                      {playingKey === guideKey ? "■ Stop" : "1. Guide"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void playCaseSound(outKey, pair.caseId)}
                      className={`rounded-full border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                        playingKey === outKey
                          ? "bg-[#0d0d0f] text-white border-[#0d0d0f]"
                          : "bg-white hover:border-[#0d0d0f] border-[#e4e6ee] text-[#0d0d0f]"
                      }`}
                    >
                      {playingKey === outKey ? "■ Stop" : "2. Synth"}
                    </button>
                  </div>

                  <div className="text-xs text-[#4f5361]">
                    Does the synth follow the imitation’s rhythm?
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(["yes", "partly", "no"] as RhythmRating[]).map((val) => {
                      const active = selected === val;
                      return (
                        <button
                          key={val}
                          type="button"
                          disabled={revealed}
                          aria-pressed={active}
                          onClick={() =>
                            setRhythmAnswers((prev) => ({ ...prev, [pair.id]: val }))
                          }
                          className={`rounded-full border py-1.5 text-xs font-semibold capitalize transition-colors cursor-pointer disabled:cursor-default ${
                            active
                              ? "bg-[#0d0d0f] text-white border-[#0d0d0f]"
                              : "bg-white hover:border-[#0d0d0f]/40 border-[#e4e6ee] text-[#4f5361]"
                          }`}
                        >
                          {val}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </div>
        </section>

        {/* Submit / Results & Export Panel */}
        <section className={tallyPayload ? "editorial-stage p-6 flex flex-col gap-4" : "editorial-card p-6 flex flex-col gap-4"}>
          {!tallyPayload ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="text-xs text-[#4f5361]">
                {allComplete
                  ? "All 13 questions answered. Submit to reveal accuracy and generate your anonymous JSON tally."
                  : `Answer the remaining items (${BLIND_ID_ITEMS.length - answeredIdCount} sound ID, ${RHYTHM_PAIR_ITEMS.length - answeredRhythmCount} rhythm pairs) to submit.`}
              </div>
              <button
                type="button"
                disabled={!allComplete}
                onClick={() => setSubmittedAt(new Date().toISOString())}
                className="rounded-full bg-[#0d0d0f] hover:bg-[#24242a] disabled:bg-[#d8dce8] disabled:text-[#8b90a0] text-white font-semibold text-xs px-5 py-2.5 cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                Submit &amp; Reveal Results
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-white">Blind Listening Test Complete</h3>
                  <p className="text-xs font-mono text-zinc-300 mt-1 tabular-nums">
                    Part 1 Accuracy:{" "}
                    <strong className="text-emerald-300">
                      {tallyPayload.task1.correct}/{tallyPayload.task1.total} (
                      {Math.round(tallyPayload.task1.accuracy * 100)}%)
                    </strong>{" "}
                    vs. 25% chance · Rhythm: Yes {tallyPayload.task2.yes} · Partly{" "}
                    {tallyPayload.task2.partly} · No {tallyPayload.task2.no}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyTally()}
                    className="rounded-full bg-[#ff5303] hover:bg-[#ff6924] text-white font-semibold text-xs px-4 py-2 cursor-pointer"
                  >
                    {copied ? "Copied JSON Tally!" : "Copy JSON Tally"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTally}
                    className="rounded-full border border-white/20 hover:bg-white/10 text-white font-semibold text-xs px-4 py-2 cursor-pointer"
                  >
                    Download .json
                  </button>
                </div>
              </div>

              <pre className="max-h-56 overflow-auto rounded-xl bg-black/50 border border-white/10 p-3.5 text-[11px] font-mono text-zinc-300">
                {JSON.stringify(tallyPayload, null, 2)}
              </pre>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
