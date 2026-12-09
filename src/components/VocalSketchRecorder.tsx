"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { RuntimeSketch } from "@/lib/dsp/runtime";
import type { SketchId } from "@/lib/presets/catalog";
import {
  decodeUploadedSketch,
  startMicCapture,
  type MicSession,
} from "@/lib/vocal/capture";
import type { VocalSketchV1 } from "@/lib/vocal/contours";

export interface ActiveVocalSketch {
  id?: SketchId;
  label: string;
  source: "recorded" | "uploaded" | "synthetic-stand-in";
  sketch: VocalSketchV1;
  runtimeSketch: RuntimeSketch;
  localPcm?: { samples: Float32Array; sampleRate: number };
}

export function computeDynRangeDb(env: number[]): number {
  if (env.length < 4) return 0;
  const db = env
    .map((v) => Math.max(v > 0 ? 20 * Math.log10(v) : -60, -60))
    .sort((a, b) => a - b);
  return db[Math.floor(db.length * 0.95)] - db[Math.floor(db.length * 0.1)];
}

export function useVocalCapture(
  onSelectSketch: (sketch: ActiveVocalSketch | null, autoPresetCaseId?: string) => void,
) {
  const fileInputId = useId();
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const sessionRef = useRef<MicSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      sessionRef.current?.cancel();
    };
  }, []);

  const stopMeterLoop = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setLevel(0);
  };

  const toggleRecord = async () => {
    setError(null);
    if (recording && sessionRef.current) {
      const session = sessionRef.current;
      sessionRef.current = null;
      setRecording(false);
      stopMeterLoop();
      setStatusMsg("Extracting vocal contours…");
      try {
        const captured = await session.stop();
        onSelectSketch({
          label: captured.label,
          source: captured.source,
          sketch: captured.sketch,
          runtimeSketch: captured.runtimeSketch,
          localPcm: captured.localPcm,
        });
        setStatusMsg(
          `Captured ${captured.sketch.durationSec.toFixed(2)}s imitation with ${captured.sketch.onsetsSec.length} onset(s).`,
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not process recording.";
        setError(msg);
        setStatusMsg(msg);
      }
      return;
    }

    try {
      const session = await startMicCapture({
        maxSec: 6,
        onAutoStop: (captured) => {
          sessionRef.current = null;
          setRecording(false);
          stopMeterLoop();
          onSelectSketch({
            label: captured.label,
            source: captured.source,
            sketch: captured.sketch,
            runtimeSketch: captured.runtimeSketch,
            localPcm: captured.localPcm,
          });
          setStatusMsg(
            `Auto-stopped at 6.0s. Extracted ${captured.sketch.onsetsSec.length} onset(s).`,
          );
        },
        onError: (msg) => {
          sessionRef.current = null;
          setRecording(false);
          stopMeterLoop();
          setError(msg);
          setStatusMsg(msg);
        },
      });
      sessionRef.current = session;
      startedAtRef.current = performance.now();
      setRecording(true);
      setElapsedSec(0);
      setStatusMsg("Recording microphone. Click Stop when finished (max 6 seconds).");

      const tick = () => {
        if (!sessionRef.current) return;
        setLevel(sessionRef.current.getLevel());
        setElapsedSec(Math.min(6, (performance.now() - startedAtRef.current) / 1000));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Microphone unavailable.";
      setError(msg);
      setStatusMsg(msg);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    setStatusMsg(`Analyzing ${file.name}…`);
    try {
      const captured = await decodeUploadedSketch(file);
      onSelectSketch({
        label: captured.label,
        source: captured.source,
        sketch: captured.sketch,
        runtimeSketch: captured.runtimeSketch,
        localPcm: captured.localPcm,
      });
      setStatusMsg(
        `Loaded ${file.name}: ${captured.sketch.durationSec.toFixed(2)}s, ${captured.sketch.onsetsSec.length} onset(s).`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Audio decode failed.";
      setError(msg);
      setStatusMsg(msg);
    }
  };

  return {
    fileInputId,
    recording,
    elapsedSec,
    level,
    error,
    statusMsg,
    toggleRecord,
    handleUpload,
  };
}

interface ActiveSketchStripProps {
  activeSketch: ActiveVocalSketch;
  onClear: () => void;
  onPlayLocalPcm?: (samples: Float32Array, sampleRate: number) => void;
}

export function ActiveSketchStrip({
  activeSketch,
  onClear,
  onPlayLocalPcm,
}: ActiveSketchStripProps) {
  const dynRange = computeDynRangeDb(activeSketch.runtimeSketch.envelope);
  const lowClarity = dynRange < 14;

  const handleDownloadSketchJson = () => {
    const payload = {
      label: activeSketch.label,
      source: "recorded",
      sketch: activeSketch.sketch,
      runtimeSketch: activeSketch.runtimeSketch,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `onomato-sketch-${Date.now()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="bg-white border border-[#e4e6ee] rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center gap-3">
      <ContourMiniPreview runtimeSketch={activeSketch.runtimeSketch} />

      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
        <span className="font-semibold text-[#0d0d0f] truncate">{activeSketch.label}</span>
        <span className="font-mono text-[11px] text-[#6e7382] tabular-nums">
          {activeSketch.sketch.durationSec.toFixed(2)}s · {activeSketch.sketch.onsetsSec.length}{" "}
          onset{activeSketch.sketch.onsetsSec.length === 1 ? "" : "s"} ·{" "}
          {Math.round(activeSketch.sketch.voicedRatio * 100)}% voiced
          {activeSketch.sketch.medianPitchHz
            ? ` (${Math.round(activeSketch.sketch.medianPitchHz)} Hz)`
            : ""}
        </span>

        {activeSketch.source === "synthetic-stand-in" ? (
          <span className="rounded-full bg-[#fff5e5] border border-[#fbe0b5] px-2 py-0.5 text-[10px] font-medium text-[#945200]">
            Sample stand-in
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#e6f8ee] border border-[#bcecd2] px-2 py-0.5 text-[10px] font-medium text-[#0d6838]">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#16a34a]" />
            Local only
          </span>
        )}

        {lowClarity && (
          <span className="rounded-full bg-[#fdecec] border border-[#f8caca] px-2 py-0.5 text-[10px] font-medium text-[#b42318]">
            Low SNR ({dynRange.toFixed(0)} dB)
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {activeSketch.localPcm && onPlayLocalPcm && (
          <button
            type="button"
            onClick={() =>
              onPlayLocalPcm(
                activeSketch.localPcm!.samples,
                activeSketch.localPcm!.sampleRate,
              )
            }
            className="rounded-full border border-[#e4e6ee] hover:border-[#0d0d0f] px-2.5 py-1 text-[11px] font-medium text-[#373a45] hover:text-[#0d0d0f] transition-colors cursor-pointer"
          >
            Hear raw
          </button>
        )}
        {activeSketch.source !== "synthetic-stand-in" && (
          <button
            type="button"
            onClick={handleDownloadSketchJson}
            title="Download extracted numeric contour JSON (no raw audio)"
            className="rounded-full border border-[#e4e6ee] hover:border-[#0d0d0f] px-2.5 py-1 text-[11px] font-medium text-[#373a45] hover:text-[#0d0d0f] transition-colors cursor-pointer"
          >
            JSON
          </button>
        )}
        <button
          type="button"
          onClick={onClear}
          className="rounded-full px-2.5 py-1 text-[11px] font-medium text-[#6e7382] hover:text-[#0d0d0f] hover:bg-[#f4f5f9] transition-colors cursor-pointer"
        >
          Clear
        </button>
      </div>
    </div>
  );
}

export function ContourMiniPreview({ runtimeSketch }: { runtimeSketch: RuntimeSketch }) {
  const w = 140;
  const h = 34;
  const env = runtimeSketch.envelope;
  const n = Math.max(2, env.length);

  const areaPts: string[] = [`0,${h}`];
  for (let i = 0; i < env.length; i++) {
    const x = (i / (n - 1)) * w;
    const y = h - Math.max(0, Math.min(1, env[i])) * (h - 6) - 2;
    areaPts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  areaPts.push(`${w},${h}`);

  const pitchSegs: string[] = [];
  let cur: string[] = [];
  for (let i = 0; i < runtimeSketch.pitchCents.length; i++) {
    const c = runtimeSketch.pitchCents[i];
    if (c === null) {
      if (cur.length > 1) pitchSegs.push(cur.join(" "));
      cur = [];
      continue;
    }
    const x = (i / Math.max(1, runtimeSketch.pitchCents.length - 1)) * w;
    const norm = Math.max(0, Math.min(1, (c + 1200) / 2400));
    const y = h - norm * (h - 8) - 4;
    cur.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  if (cur.length > 1) pitchSegs.push(cur.join(" "));

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`Vocal contour preview with ${runtimeSketch.onsetsSec.length} detected onsets`}
      className="shrink-0 rounded-lg bg-[#f4f5f9] border border-[#e4e6ee]"
    >
      <polygon points={areaPts.join(" ")} fill="rgba(255, 83, 3, 0.16)" />
      <polyline
        points={areaPts.slice(1, -1).join(" ")}
        fill="none"
        stroke="#ff5303"
        strokeWidth="1.3"
      />
      {pitchSegs.map((pts, idx) => (
        <polyline
          key={idx}
          points={pts}
          fill="none"
          stroke="#0d0d0f"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ))}
      {runtimeSketch.onsetsSec.map((t, idx) => {
        const x = (t / Math.max(0.05, runtimeSketch.durationSec)) * w;
        return (
          <line
            key={idx}
            x1={x}
            y1={3}
            x2={x}
            y2={h - 3}
            stroke="#d97706"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        );
      })}
    </svg>
  );
}
