"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { generateModule, measureModuleSize } from "@/lib/dsp/codegen";
import type { Patch } from "@/lib/dsp/runtime";
import { encodeWav } from "@/lib/dsp/wav";
import { MAX_RECOMMENDED_URL_CHARS, measureShareHash } from "@/lib/share/url-codec";

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  patch: Patch;
  prompt: string;
  macros: Record<string, number>;
  voiceFollow: number;
  channels: Float32Array[] | null;
  sampleRate: number;
}

let cachedRuntime: string | null = null;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "onomato-sound";
}

export function ExportModal({
  open,
  onClose,
  patch,
  prompt,
  macros,
  voiceFollow,
  channels,
  sampleRate,
}: ExportModalProps) {
  const [runtimeSource, setRuntimeSource] = useState<string | null>(cachedRuntime);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [compactJs, setCompactJs] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const priorFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      priorFocusRef.current = document.activeElement as HTMLElement | null;
      const raf = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    if (priorFocusRef.current && typeof priorFocusRef.current.focus === "function") {
      priorFocusRef.current.focus();
      priorFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open || cachedRuntime) return;
    let active = true;
    fetch("/onomato-runtime.mjs")
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
      .then((txt) => {
        cachedRuntime = txt;
        if (active) setRuntimeSource(txt);
      })
      .catch(() => {
        if (active) {
          setRuntimeError("Could not load /onomato-runtime.mjs. Run npm run build:runtime.");
        }
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const jsCode = useMemo(() => {
    if (!runtimeSource) return "";
    return generateModule(patch, runtimeSource, {
      prompt,
      macros,
      voiceFollow,
      compact: compactJs,
    });
  }, [patch, runtimeSource, prompt, macros, voiceFollow, compactJs]);

  const sizeBreakdown = useMemo(() => {
    if (!runtimeSource) return null;
    return measureModuleSize(patch, runtimeSource, {
      prompt,
      macros,
      voiceFollow,
      compact: compactJs,
    });
  }, [patch, runtimeSource, prompt, macros, voiceFollow, compactJs]);

  const shareInfo = useMemo(() => {
    return measureShareHash({ v: 1, prompt, patch, macros, voiceFollow });
  }, [prompt, patch, macros, voiceFollow]);

  const wavBytes = useMemo(() => {
    if (!open || !channels || !channels[0]?.length) return null;
    return encodeWav(channels, sampleRate);
  }, [open, channels, sampleRate]);

  if (!open) return null;

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 2000);
    } catch {
      setCopied("Copy failed (check clipboard permissions)");
    }
  };

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const shareFullUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/${shareInfo.hash}`
      : shareInfo.hash;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d0d0f]/50 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        className="bg-white border border-[#e4e6ee] rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 flex flex-col gap-5"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#eceef5] pb-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#ff5303] mb-0.5">
              Export Synthesizer
            </p>
            <h2
              id="export-modal-title"
              className="text-lg font-extrabold tracking-tight text-[#0d0d0f]"
            >
              {patch.name}
            </h2>
            <p className="text-xs text-[#5c6070] mt-0.5">
              Own this sound as a standalone zero-dependency ES module, PCM16 WAV, or shareable URL.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="rounded-full border border-[#e4e6ee] hover:border-[#0d0d0f] px-3 py-1.5 text-xs font-medium text-[#4f5361] hover:text-[#0d0d0f] transition-colors cursor-pointer shrink-0"
          >
            Close
          </button>
        </div>

        {/* 1. WAV + Share URL + Patch JSON Quick Export Row */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            disabled={!wavBytes}
            onClick={() =>
              wavBytes &&
              triggerDownload(
                new Blob([wavBytes.slice().buffer], { type: "audio/wav" }),
                `${slugify(patch.name)}.wav`,
              )
            }
            className="rounded-2xl bg-[#f4f5f9] hover:bg-[#eceef5] border border-transparent hover:border-[#0d0d0f]/20 p-4 text-left transition-colors cursor-pointer disabled:opacity-50"
          >
            <div className="text-xs font-bold text-[#0d0d0f]">Download .WAV</div>
            <div className="text-[11px] font-mono text-[#6e7382] mt-1 tabular-nums">
              {wavBytes ? `${formatBytes(wavBytes.byteLength)} · 44.1kHz PCM16` : "Render required"}
            </div>
          </button>

          <button
            type="button"
            onClick={() => copyText("url", shareFullUrl)}
            className="rounded-2xl bg-[#f4f5f9] hover:bg-[#eceef5] border border-transparent hover:border-[#ff5303]/40 p-4 text-left transition-colors cursor-pointer"
          >
            <div className="text-xs font-bold text-[#ff5303]">
              {copied === "url" ? "Copied Share Link!" : "Copy Share URL"}
            </div>
            <div className="text-[11px] font-mono text-[#6e7382] mt-1 tabular-nums">
              {shareInfo.length.toLocaleString()} chars{" "}
              {shareInfo.withinSoftCap
                ? `(≤ ${MAX_RECOMMENDED_URL_CHARS.toLocaleString()} OK)`
                : "(long URL)"}
            </div>
          </button>

          <button
            type="button"
            onClick={() => copyText("json", JSON.stringify(patch, null, 2))}
            className="rounded-2xl bg-[#f4f5f9] hover:bg-[#eceef5] border border-transparent hover:border-[#0d0d0f]/20 p-4 text-left transition-colors cursor-pointer"
          >
            <div className="text-xs font-bold text-[#0d0d0f]">
              {copied === "json" ? "Copied JSON!" : "Copy Patch JSON"}
            </div>
            <div className="text-[11px] font-mono text-[#6e7382] mt-1 tabular-nums">
              {formatBytes(new TextEncoder().encode(JSON.stringify(patch)).byteLength)} · PatchGraphV1
            </div>
          </button>
        </div>

        {/* 2. Standalone JS ES Module */}
        <div className="rounded-2xl bg-[#f4f5f9] p-4 sm:p-5 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-[#0d0d0f]">
                Standalone ES Module (playSound)
              </h3>
              <p className="text-[11px] text-[#5c6070] mt-0.5">
                Embeds the exact verified <code className="text-[#0d0d0f]">onomato-runtime.mjs</code> — zero dependencies, zero audio files.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-[#373a45] font-medium cursor-pointer select-none">
              <input
                type="checkbox"
                checked={compactJs}
                onChange={(e) => setCompactJs(e.target.checked)}
                className="accent-[#ff5303] h-3.5 w-3.5 cursor-pointer"
              />
              <span>Compact</span>
            </label>
          </div>

          {sizeBreakdown && (
            <div className="flex flex-wrap gap-1.5 text-[11px] font-mono text-[#5c6070] tabular-nums">
              <span className="rounded-full bg-white border border-[#e4e6ee] px-2.5 py-0.5">
                Total <strong className="text-[#0d0d0f]">{formatBytes(sizeBreakdown.totalBytes)}</strong>
              </span>
              <span className="rounded-full bg-white border border-[#e4e6ee] px-2.5 py-0.5">
                Patch {formatBytes(sizeBreakdown.patchBytes)}
              </span>
              <span className="rounded-full bg-white border border-[#e4e6ee] px-2.5 py-0.5">
                Runtime {formatBytes(sizeBreakdown.runtimeBytes)}
              </span>
              <span className="rounded-full bg-white border border-[#e4e6ee] px-2.5 py-0.5">
                Wrapper {formatBytes(sizeBreakdown.wrapperBytes)}
              </span>
            </div>
          )}

          {runtimeError ? (
            <p className="text-xs text-[#b42318]">{runtimeError}</p>
          ) : (
            <pre className="max-h-56 overflow-auto rounded-xl bg-[#0d0d0f] p-4 text-[11px] font-mono text-zinc-200 leading-relaxed">
              {jsCode
                ? jsCode.slice(0, 2600) +
                  (jsCode.length > 2600
                    ? "\n// … (full verified runtime embedded in copy/download)"
                    : "")
                : "Loading runtime…"}
            </pre>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={!jsCode}
              onClick={() => copyText("js", jsCode)}
              className="rounded-full bg-[#0d0d0f] hover:bg-[#24242a] text-white font-semibold text-xs px-4 py-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {copied === "js" ? "Copied Standalone JS!" : "Copy Standalone .mjs"}
            </button>
            <button
              type="button"
              disabled={!jsCode}
              onClick={() =>
                triggerDownload(
                  new Blob([jsCode], { type: "text/javascript;charset=utf-8" }),
                  `${slugify(patch.name)}.mjs`,
                )
              }
              className="rounded-full border border-[#cdd1df] bg-white hover:border-[#0d0d0f] text-[#0d0d0f] font-semibold text-xs px-4 py-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              Download .mjs
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
