"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { AcousticFeatures } from "@/lib/analysis/features";
import { HOP_SEC } from "@/lib/analysis/features";
import { powerSpectrum } from "@/lib/analysis/fft";
import type { GateResult } from "@/lib/analysis/gates";
import type { RuntimeSketch } from "@/lib/dsp/runtime";

type VizTab = "waveform" | "spectrum" | "contour";

interface AudioVisualizerProps {
  patchName: string;
  origin: "hand-authored" | "llm-generated";
  durationSec: number;
  notes?: string | null;
  canPlay: boolean;
  onPlay: () => void;
  hasHeardSound: boolean;
  volume: number;
  onVolumeChange: (v: number) => void;
  onPlayVariations: () => void;
  variationIndex: number | null;
  statusBadge: {
    label: string;
    tone: "pass" | "limit" | "fail" | "verifying";
  } | null;
  onStatusClick?: () => void;
  channels: Float32Array[] | null;
  dryChannels?: Float32Array[] | null;
  sampleRate: number;
  features: AcousticFeatures | null;
  sketch: RuntimeSketch | null;
  gateD: GateResult | null;
  analyser: AnalyserNode | null;
  playing: boolean;
  progress: number;
}

export function AudioVisualizer({
  patchName,
  origin,
  durationSec,
  notes,
  canPlay,
  onPlay,
  hasHeardSound,
  volume,
  onVolumeChange,
  onPlayVariations,
  variationIndex,
  statusBadge,
  onStatusClick,
  channels,
  dryChannels,
  sampleRate,
  features,
  sketch,
  gateD,
  analyser,
  playing,
  progress,
}: AudioVisualizerProps) {
  const [tab, setTab] = useState<VizTab>(sketch ? "contour" : "waveform");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotionRef = useRef(false);

  const effectiveTab: VizTab = tab === "contour" && !sketch ? "waveform" : tab;

  useEffect(() => {
    if (typeof window !== "undefined") {
      reducedMotionRef.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
  }, []);

  const staticSpectrum = useMemo(() => {
    if (!channels || !channels[0]?.length) return null;
    const mono = channels[0];
    const size = 2048;
    const numBins = size >> 1;
    const acc = new Float64Array(numBins);
    const step = Math.max(1024, Math.floor(mono.length / 24));
    let count = 0;
    for (let pos = 0; pos < mono.length; pos += step) {
      const p = powerSpectrum(mono, pos, size);
      for (let k = 0; k < numBins; k++) acc[k] += p[k];
      count++;
    }
    if (count > 0) for (let k = 0; k < numBins; k++) acc[k] /= count;
    return { bins: acc, sr: sampleRate, size };
  }, [channels, sampleRate]);

  const outputEnvelopeNorm = useMemo(() => {
    const src = dryChannels?.[0] ?? channels?.[0];
    if (!src || !src.length) return null;
    const hop = Math.max(1, Math.round(sampleRate * HOP_SEC));
    const frames = Math.ceil(src.length / hop);
    const rms: number[] = new Array(frames);
    let max = 1e-6;
    for (let f = 0; f < frames; f++) {
      let s = 0;
      const a = f * hop;
      const b = Math.min(src.length, a + hop);
      for (let i = a; i < b; i++) s += src[i] * src[i];
      const r = Math.sqrt(s / Math.max(1, b - a));
      rms[f] = r;
      if (r > max) max = r;
    }
    return rms.map((r) => r / max);
  }, [channels, dryChannels, sampleRate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId: number | null = null;

    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.max(120, Math.floor(rect.height));
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Pure Ink Black stage canvas + ultra-subtle architectural grid
      ctx.fillStyle = "#0d0d0f";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(255,255,255,0.045)";
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (h / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let i = 1; i < 6; i++) {
        const x = (w / 6) * i;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }

      if (effectiveTab === "waveform") {
        const mono = channels?.[0];
        const mid = h / 2;
        if (mono && mono.length) {
          ctx.strokeStyle = "rgba(255,255,255,0.78)";
          ctx.lineWidth = 1.25;
          const samplesPerPx = mono.length / w;
          ctx.beginPath();
          for (let x = 0; x < w; x++) {
            const a = Math.floor(x * samplesPerPx);
            const b = Math.min(mono.length, Math.max(a + 1, Math.floor((x + 1) * samplesPerPx)));
            let lo = 1;
            let hi = -1;
            for (let i = a; i < b; i++) {
              const v = mono[i];
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            const yTop = mid - hi * (mid - 16);
            const yBot = mid - lo * (mid - 16);
            ctx.moveTo(x, yTop);
            ctx.lineTo(x, Math.max(yTop + 1, yBot));
          }
          ctx.stroke();

          if (features?.onsetsSec.length && features.durationSec > 0) {
            ctx.strokeStyle = "rgba(255,83,3,0.45)";
            ctx.setLineDash([3, 3]);
            for (const t of features.onsetsSec) {
              const ox = (t / features.durationSec) * w;
              ctx.beginPath();
              ctx.moveTo(ox, 10);
              ctx.lineTo(ox, h - 10);
              ctx.stroke();
            }
            ctx.setLineDash([]);
          }
        }

        // Live real-time oscilloscope trace in signature vermilion
        if (playing && analyser && !reducedMotionRef.current) {
          const td = new Float32Array(analyser.fftSize);
          analyser.getFloatTimeDomainData(td);
          ctx.strokeStyle = "#ff5303";
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          for (let x = 0; x < w; x++) {
            const idx = Math.floor((x / w) * td.length);
            const y = mid - td[idx] * (mid - 18);
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }

        if (playing && !reducedMotionRef.current) {
          const px = progress * w;
          ctx.strokeStyle = "#ff5303";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(px, 0);
          ctx.lineTo(px, h);
          ctx.stroke();
        }
      } else if (effectiveTab === "spectrum") {
        const numBars = 64;
        const minHz = 40;
        const maxHz = Math.min(16000, sampleRate / 2);

        const drawBars = (getMagDb: (fLo: number, fHi: number) => number, fill: string) => {
          const barW = w / numBars;
          ctx.fillStyle = fill;
          for (let b = 0; b < numBars; b++) {
            const fLo = minHz * Math.pow(maxHz / minHz, b / numBars);
            const fHi = minHz * Math.pow(maxHz / minHz, (b + 1) / numBars);
            const db = getMagDb(fLo, fHi);
            const norm = Math.max(0, Math.min(1, (db + 85) / 80));
            const bh = norm * (h - 28);
            ctx.fillRect(b * barW + 1.5, h - 18 - bh, Math.max(1.5, barW - 3), bh);
          }
        };

        if (staticSpectrum) {
          const binHz = staticSpectrum.sr / staticSpectrum.size;
          drawBars((fLo, fHi) => {
            const k0 = Math.max(1, Math.floor(fLo / binHz));
            const k1 = Math.min(
              staticSpectrum.bins.length - 1,
              Math.max(k0, Math.ceil(fHi / binHz)),
            );
            let peak = 1e-12;
            for (let k = k0; k <= k1; k++) peak = Math.max(peak, staticSpectrum.bins[k]);
            return 10 * Math.log10(peak + 1e-12);
          }, "rgba(255,255,255,0.34)");
        }

        if (playing && analyser && !reducedMotionRef.current) {
          const freqData = new Float32Array(analyser.frequencyBinCount);
          analyser.getFloatFrequencyData(freqData);
          const binHz = sampleRate / analyser.fftSize;
          drawBars((fLo, fHi) => {
            const k0 = Math.max(1, Math.floor(fLo / binHz));
            const k1 = Math.min(freqData.length - 1, Math.max(k0, Math.ceil(fHi / binHz)));
            let peak = -120;
            for (let k = k0; k <= k1; k++) peak = Math.max(peak, freqData[k]);
            return peak;
          }, "rgba(255,83,3,0.75)");
        }

        if (features && features.centroidHz > minHz && features.centroidHz < maxHz) {
          const cx = (Math.log(features.centroidHz / minHz) / Math.log(maxHz / minHz)) * w;
          ctx.strokeStyle = "#ff5303";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(cx, 10);
          ctx.lineTo(cx, h - 18);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "#ff8547";
          ctx.font = "10px monospace";
          ctx.fillText(
            `Centroid ${Math.round(features.centroidHz)} Hz`,
            Math.min(w - 120, Math.max(8, cx + 6)),
            20,
          );
        }

        ctx.fillStyle = "rgba(161,161,170,0.7)";
        ctx.font = "10px monospace";
        for (const hz of [100, 500, 1000, 4000, 12000]) {
          const lx = (Math.log(hz / minHz) / Math.log(maxHz / minHz)) * w;
          ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, Math.max(4, lx - 10), h - 5);
        }
      } else if (effectiveTab === "contour" && sketch) {
        const padT = 22;
        const padB = 22;
        const plotH = h - padT - padB;
        const spanSec = Math.max(0.1, sketch.durationSec);

        // Synthesized output envelope (crisp white/ice line + subtle fill)
        if (outputEnvelopeNorm && outputEnvelopeNorm.length > 1) {
          const outFrames = Math.min(
            outputEnvelopeNorm.length,
            Math.max(2, Math.round(spanSec / HOP_SEC)),
          );
          ctx.beginPath();
          ctx.moveTo(0, padT + plotH);
          for (let i = 0; i < outFrames; i++) {
            const x = (i / (outFrames - 1)) * w;
            const y = padT + plotH - Math.min(1, outputEnvelopeNorm[i]) * plotH;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(w, padT + plotH);
          ctx.closePath();
          ctx.fillStyle = "rgba(255,255,255,0.10)";
          ctx.fill();

          ctx.beginPath();
          for (let i = 0; i < outFrames; i++) {
            const x = (i / (outFrames - 1)) * w;
            const y = padT + plotH - Math.min(1, outputEnvelopeNorm[i]) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        // User vocal imitation envelope (dashed vermilion stroke)
        if (sketch.envelope.length > 1) {
          ctx.beginPath();
          for (let i = 0; i < sketch.envelope.length; i++) {
            const x = (i / (sketch.envelope.length - 1)) * w;
            const y = padT + plotH - Math.min(1, sketch.envelope[i]) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = "#ff5303";
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Imitation onset markers
        ctx.fillStyle = "#ff8547";
        for (const t of sketch.onsetsSec) {
          const ox = (t / spanSec) * w;
          ctx.beginPath();
          ctx.moveTo(ox, padT - 3);
          ctx.lineTo(ox - 4, padT - 10);
          ctx.lineTo(ox + 4, padT - 10);
          ctx.closePath();
          ctx.fill();
        }

        ctx.font = "10px monospace";
        ctx.fillStyle = "#ff6d2b";
        ctx.fillText("--- Your Voice", 12, h - 6);
        ctx.fillStyle = "#ffffff";
        ctx.fillText("━━ Synth Output (Gate D)", 118, h - 6);
        ctx.fillStyle = "#a1a1aa";
        ctx.fillText("▼ Onsets", w - 68, h - 6);
      }

      if (playing && !reducedMotionRef.current) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    effectiveTab,
    channels,
    dryChannels,
    sampleRate,
    features,
    sketch,
    staticSpectrum,
    outputEnvelopeNorm,
    analyser,
    playing,
    progress,
  ]);

  // Accessible text equivalent per PLAN §7
  const textSummary = useMemo(() => {
    if (effectiveTab === "contour" && gateD && !gateD.skipped) {
      return gateD.checks.map((c) => `${c.label}: ${c.measured}`).join(" · ");
    }
    if (!features) return "Rendering verified audio…";
    return `Peak ${features.peakDbfs.toFixed(1)} dBFS · Active ${features.activeDurationSec.toFixed(2)}s · Attack ${Math.round(features.attackSec * 1000)} ms · Centroid ${Math.round(features.centroidHz)} Hz`;
  }, [effectiveTab, gateD, features]);

  const badgeClass =
    statusBadge?.tone === "pass"
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/25"
      : statusBadge?.tone === "limit"
        ? "bg-amber-500/15 text-amber-300 border-amber-400/25"
        : statusBadge?.tone === "fail"
          ? "bg-rose-500/15 text-rose-300 border-rose-400/25"
          : "bg-white/10 text-zinc-300 border-white/15";

  return (
    <section aria-label="Instrument stage and acoustic visualizer" className="editorial-stage overflow-hidden">
      {/* Top Integrated Transport Strip */}
      <div className="px-5 py-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={onPlay}
            disabled={!canPlay}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              playing
                ? "bg-white text-[#0d0d0f] hover:bg-zinc-200"
                : "bg-[#ff5303] hover:bg-[#ff6924] text-white"
            } disabled:bg-zinc-800 disabled:text-zinc-500`}
          >
            <span aria-hidden="true">{playing ? "■" : "▶"}</span>
            <span>{playing ? "Stop" : "Play"}</span>
            <kbd className="hidden sm:inline rounded bg-black/20 px-1.5 py-0.5 text-[10px] font-mono opacity-85">
              Space
            </kbd>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm sm:text-[15px] font-bold text-white tracking-tight truncate">
                {patchName}
              </h2>
              <span className="text-[11px] text-zinc-400 font-mono tabular-nums">
                {durationSec.toFixed(2)}s · {origin === "hand-authored" ? "Preset" : "AI Synth"}
              </span>
              {!hasHeardSound && (
                <span className="hidden md:inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-zinc-200">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#ff5303] animate-pulse" />
                  Press Space to hear
                </span>
              )}
            </div>
            {notes && (
              <p className="text-xs text-zinc-400 truncate mt-0.5 max-w-xl">{notes}</p>
            )}
          </div>
        </div>

        {/* Right Audio Controls: Gate Status + 5 Variations + Volume */}
        <div className="flex flex-wrap items-center gap-2">
          {statusBadge && (
            <button
              type="button"
              onClick={onStatusClick}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-opacity hover:opacity-90 cursor-pointer ${badgeClass}`}
            >
              {statusBadge.label}
            </button>
          )}

          <button
            type="button"
            onClick={onPlayVariations}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
              variationIndex !== null
                ? "border-[#ff5303] bg-[#ff5303]/20 text-white"
                : "border-white/15 text-zinc-200 hover:bg-white/10"
            }`}
          >
            {variationIndex !== null ? `Variation ${variationIndex + 1}/5…` : "5 Variations"}
          </button>

          <label
            className="hidden sm:inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] text-zinc-300"
            title="Master output volume (safety soft-limiter active)"
          >
            <svg
              aria-hidden="true"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-zinc-400"
            >
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            </svg>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(volume * 100)}
              aria-label="Master output volume (safety limiter active)"
              onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
              className="onomato-range w-14 cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* Main High-Contrast Acoustic Canvas + Mews-Style Floating Pill Tabs */}
      <div className="relative h-48 sm:h-52 w-full bg-[#0d0d0f]">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`${effectiveTab} visualization: ${textSummary}`}
          className="h-full w-full block"
        />

        {/* Floating Pill View Switcher (Mews Hero Style) */}
        <div
          role="tablist"
          aria-label="Visualizer views"
          className="absolute top-3 right-4 inline-flex items-center gap-0.5 rounded-full bg-white/10 backdrop-blur-md p-1"
        >
          {(
            [
              { id: "waveform", label: "Wave" },
              { id: "spectrum", label: "Spectrum" },
              ...(sketch ? [{ id: "contour", label: "Voice Match" }] : []),
            ] as { id: VizTab; label: string }[]
          ).map((t) => {
            const active = effectiveTab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? "bg-white text-[#0d0d0f]"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Accessible Acoustic Metrics Readout */}
      <div className="px-5 py-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-zinc-400 tabular-nums">
        <span>{textSummary}</span>
        {features && (
          <span className="hidden md:inline text-zinc-500">
            Bands L/M/H {Math.round(features.bands.low * 100)}/
            {Math.round(features.bands.mid * 100)}/{Math.round(features.bands.high * 100)}%
          </span>
        )}
      </div>
    </section>
  );
}
