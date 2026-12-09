"use client";

import Link from "next/link";
import { useState } from "react";
import type { ProviderChoice } from "@/lib/pipeline/loop";
import { LAB_CASES, SFX_LIBRARY } from "@/lib/presets/catalog";
import {
  ActiveSketchStrip,
  useVocalCapture,
  type ActiveVocalSketch,
} from "./VocalSketchRecorder";

export type { ProviderChoice };

export interface ServerHealthInfo {
  anyConfigured: boolean;
  audioCriticAvailable: boolean;
  defaultModel: string;
  providers: {
    google: boolean;
    openai: boolean;
    deepseek: boolean;
  };
}

interface PromptBarProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  activeSketch: ActiveVocalSketch | null;
  onSelectSketch: (sketch: ActiveVocalSketch | null, autoPresetCaseId?: string) => void;
  onPlayLocalPcm?: (samples: Float32Array, sampleRate: number) => void;
  activeCaseId: string | null;
  onSelectPreset: (caseId: string) => void;
  onGenerate: () => void;
  onCancelGenerate?: () => void;
  generating: boolean;
  useCritic: boolean;
  onUseCriticChange: (v: boolean) => void;
  provider: ProviderChoice;
  onProviderChange: (p: ProviderChoice) => void;
  byokKey: string;
  onByokKeyChange: (k: string) => void;
  serverHealth?: ServerHealthInfo | null;
  liveStatusMessage?: string | null;
  apiMessage?: string | null;
  apiMessageKind?: "info" | "warning" | "error" | "success";
}

const VOICE_ONLY_CHIPS = [
  "Laser ricochet",
  "Metallic chime",
  "Crisp percussive hit",
  "Windy sci-fi whoosh",
];

// Curated single preset bar: 3 vocal examples + remaining typical presets (zero duplication)
const VOCAL_PRESETS: { caseId: string; label: string }[] = [
  { caseId: "vocal-pew", label: "“pew-pew” Laser" },
  { caseId: "vocal-beatbox-rain", label: "“boots-tk” Rain" },
  { caseId: "vocal-whisper", label: "Whisper (Edge)" },
];

function PresetChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full px-2.5 py-1 text-xs font-medium border transition-colors cursor-pointer ${
        active
          ? "bg-[#0d0d0f] text-white border-[#0d0d0f]"
          : "bg-white hover:border-[#0d0d0f]/40 border-[#e4e6ee] text-[#373a45]"
      }`}
    >
      {label}
    </button>
  );
}

function bannerTone(kind: "info" | "warning" | "error" | "success") {
  switch (kind) {
    case "success":
      return "border-[#bcecd2] bg-[#e6f8ee] text-[#0d6838]";
    case "error":
      return "border-[#f8caca] bg-[#fdecec] text-[#b42318]";
    case "warning":
      return "border-[#fbe0b5] bg-[#fff5e5] text-[#945200]";
    default:
      return "border-[#d5ddfb] bg-[#eef2ff] text-[#3538cd]";
  }
}

export function PromptBar({
  prompt,
  onPromptChange,
  activeSketch,
  onSelectSketch,
  onPlayLocalPcm,
  activeCaseId,
  onSelectPreset,
  onGenerate,
  onCancelGenerate,
  generating,
  useCritic,
  onUseCriticChange,
  provider,
  onProviderChange,
  byokKey,
  onByokKeyChange,
  serverHealth,
  liveStatusMessage,
  apiMessage,
  apiMessageKind = "warning",
}: PromptBarProps) {
  const [showSettings, setShowSettings] = useState(false);

  const vocal = useVocalCapture(onSelectSketch);
  const hasSketch = Boolean(activeSketch);
  const trimmed = prompt.trim();
  const mode: "voice+text" | "text" | "voice" =
    hasSketch && trimmed ? "voice+text" : hasSketch ? "voice" : "text";
  const canGenerate = Boolean(trimmed || hasSketch) && !generating;

  const textPresets = LAB_CASES.filter(
    (c) => c.category === "typical" && c.id !== "vocal-pew",
  );
  const hasAnyKey = Boolean(byokKey.trim() || serverHealth?.anyConfigured);
  const criticReady = Boolean(byokKey.trim() || serverHealth?.audioCriticAvailable);
  const settingsActive = Boolean(byokKey.trim() || useCritic || provider !== "auto");

  return (
    <section
      aria-label="Sound composer"
      className="editorial-card p-3.5 sm:p-5 flex flex-col gap-3"
    >
      <div className="sr-only" aria-live="polite">
        {vocal.statusMsg}
      </div>

      {/* Unified Single Command Bar: Record + Upload + Describe + Settings + Generate */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canGenerate) onGenerate();
        }}
        className="bg-white border border-[#e4e6ee] focus-within:border-[#0d0d0f] rounded-2xl p-1.5 sm:p-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 transition-colors"
      >
        {/* Left: Vocal Capture Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={vocal.toggleRecord}
            aria-pressed={vocal.recording}
            className={`inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
              vocal.recording
                ? "bg-[#b42318] hover:bg-[#991b1b] text-white"
                : "bg-[#ff5303] hover:bg-[#e54700] text-white"
            }`}
          >
            {vocal.recording ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-[2px] bg-white animate-pulse"
                />
                <span className="tabular-nums">Stop · {vocal.elapsedSec.toFixed(1)}s</span>
              </>
            ) : (
              <>
                <svg
                  aria-hidden="true"
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" x2="12" y1="19" y2="22" />
                </svg>
                <span>Record Voice</span>
              </>
            )}
          </button>

          <label
            htmlFor={vocal.fileInputId}
            title="Upload a short vocal audio clip (stays in browser)"
            className="h-8 w-8 rounded-full border border-[#e4e6ee] hover:border-[#0d0d0f] flex items-center justify-center text-[#5c6070] hover:text-[#0d0d0f] transition-colors cursor-pointer shrink-0"
          >
            <span className="sr-only">Upload vocal audio clip</span>
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" x2="12" y1="3" y2="15" />
            </svg>
          </label>
          <input
            id={vocal.fileInputId}
            type="file"
            accept="audio/*"
            onChange={vocal.handleUpload}
            className="sr-only"
          />
        </div>

        <span aria-hidden="true" className="hidden sm:block h-5 w-px bg-[#e4e6ee] shrink-0" />

        {/* Center: Clean Prompt Input */}
        <label htmlFor="onomato-prompt-input" className="sr-only">
          Describe the sound timbre
        </label>
        <input
          id="onomato-prompt-input"
          type="text"
          value={prompt}
          disabled={generating}
          onChange={(e) => onPromptChange(e.target.value)}
          placeholder={
            hasSketch
              ? "Add timbre words (optional): e.g. laser ricochet in a wet cave…"
              : "Describe any sound: e.g. laser ricochet in a wet cave, footstep on snow…"
          }
          className="flex-1 min-w-0 bg-transparent px-2.5 py-2 text-sm text-[#0d0d0f] placeholder:text-[#8b90a0] focus:outline-none disabled:opacity-60"
        />

        {/* Right: Settings Popover Trigger + Generate Pill CTA */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowSettings((s) => !s)}
            aria-expanded={showSettings}
            aria-label="Model, BYOK, and Audio Critic settings"
            title="Model, BYOK & Audio Critic settings"
            className={`relative h-9 w-9 rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
              showSettings
                ? "border-[#0d0d0f] bg-[#0d0d0f] text-white"
                : "border-[#e4e6ee] hover:border-[#0d0d0f] text-[#5c6070] hover:text-[#0d0d0f]"
            }`}
          >
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="4" x2="20" y1="6" y2="6" />
              <line x1="4" x2="20" y1="12" y2="12" />
              <line x1="4" x2="20" y1="18" y2="18" />
              <circle cx="9" cy="6" r="2" fill="currentColor" />
              <circle cx="15" cy="12" r="2" fill="currentColor" />
              <circle cx="10" cy="18" r="2" fill="currentColor" />
            </svg>
            {settingsActive && !showSettings && (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 h-2 w-2 rounded-full bg-[#ff5303]"
              />
            )}
          </button>

          <button
            type="submit"
            disabled={!canGenerate}
            className="flex-1 sm:flex-initial rounded-full bg-[#0d0d0f] hover:bg-[#24242a] disabled:bg-[#d8dce8] disabled:text-[#8b90a0] text-white font-semibold text-xs px-5 py-2.5 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {generating ? "Synthesizing…" : "Generate"}
          </button>

          {generating && onCancelGenerate && (
            <button
              type="button"
              onClick={onCancelGenerate}
              className="rounded-full border border-[#f8caca] bg-[#fdecec] hover:bg-[#fbdada] text-[#b42318] font-semibold text-xs px-3.5 py-2.5 cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      </form>

      {/* Live Microphone Input Meter */}
      {vocal.recording && (
        <div className="bg-white border border-[#f8caca] rounded-xl px-3.5 py-2.5 flex items-center gap-3">
          <span className="text-[11px] font-mono font-semibold text-[#b42318] tabular-nums shrink-0">
            REC
          </span>
          <div
            className="flex-1 h-2 rounded-full bg-[#f4f5f9] overflow-hidden"
            role="meter"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(vocal.level * 100)}
          >
            <div
              className="h-full bg-[#ff5303] rounded-full transition-[width] duration-75"
              style={{ width: `${Math.max(3, Math.round(vocal.level * 100))}%` }}
            />
          </div>
          <span className="text-[11px] font-mono text-[#6e7382] tabular-nums shrink-0">
            {vocal.elapsedSec.toFixed(1)}s / 6.0s
          </span>
        </div>
      )}

      {/* Mic / Upload Error */}
      {vocal.error && (
        <div
          role="alert"
          className="rounded-xl border border-[#f8caca] bg-[#fdecec] px-3.5 py-2 text-xs text-[#b42318]"
        >
          {vocal.error}
        </div>
      )}

      {/* Active Vocal Contour Strip */}
      {activeSketch && !vocal.recording && (
        <ActiveSketchStrip
          activeSketch={activeSketch}
          onClear={() => onSelectSketch(null)}
          onPlayLocalPcm={onPlayLocalPcm}
        />
      )}

      {/* Voice-Only 1-Click Timbre Chips */}
      {mode === "voice" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-[#6e7382] mr-1">Add a timbre:</span>
          {VOICE_ONLY_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={generating}
              onClick={() => onPromptChange(chip)}
              className="rounded-full border border-[#ffd4c0] bg-[#fff1eb] hover:bg-[#ffe4d6] px-3 py-1 text-xs font-medium text-[#b83900] transition-colors cursor-pointer"
            >
              + {chip}
            </button>
          ))}
        </div>
      )}

      {/* Collapsible AI Settings Drawer (Progressive Disclosure) */}
      {showSettings && (
        <div className="bg-white border border-[#e4e6ee] rounded-xl p-4 flex flex-col gap-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="provider-select" className="font-semibold text-[#0d0d0f]">
                AI Provider
              </label>
              <select
                id="provider-select"
                value={provider}
                onChange={(e) => onProviderChange(e.target.value as ProviderChoice)}
                className="rounded-xl border border-[#e4e6ee] bg-[#f4f5f9] px-3 py-2 text-xs text-[#0d0d0f]"
              >
                <option value="auto">Auto (Gemini Flash-Lite chain → fallback)</option>
                <option value="google">Google Gemini (Flash-Lite → 2.5 Flash chain)</option>
                <option value="openai">OpenAI (gpt-4.1-mini)</option>
                <option value="deepseek">DeepSeek (deepseek-flash)</option>
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="byok-input" className="font-semibold text-[#0d0d0f]">
                BYOK API Key{" "}
                <span className="font-normal text-[#6e7382]">(memory only, never stored)</span>
              </label>
              <input
                id="byok-input"
                type="password"
                value={byokKey}
                onChange={(e) => onByokKeyChange(e.target.value)}
                placeholder="Optional — sent only via x-byok-key header"
                autoComplete="off"
                className="rounded-xl border border-[#e4e6ee] bg-[#f4f5f9] px-3 py-2 text-xs text-[#0d0d0f] placeholder:text-[#8b90a0] font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#eceef5]">
            <label
              className="inline-flex items-center gap-2 text-xs text-[#0d0d0f] font-medium cursor-pointer select-none"
              title={
                criticReady
                  ? "Run 2-stage blind Gemini Audio Critic after deterministic Gates A–D"
                  : "Requires a Gemini API key (server env or BYOK)"
              }
            >
              <input
                type="checkbox"
                checked={useCritic}
                disabled={generating}
                onChange={(e) => onUseCriticChange(e.target.checked)}
                className="accent-[#ff5303] h-3.5 w-3.5 rounded cursor-pointer"
              />
              <span>2-Stage Blind Audio Critic</span>
              <span className="text-[11px] font-normal text-[#6e7382]">
                (optional Gemini audio review)
              </span>
            </label>

            <span className="text-[11px] font-mono text-[#6e7382]">
              Server keys: Gemini {serverHealth?.providers.google ? "ON" : "OFF"} · OpenAI{" "}
              {serverHealth?.providers.openai ? "ON" : "OFF"} · DeepSeek{" "}
              {serverHealth?.providers.deepseek ? "ON" : "OFF"}
            </span>
          </div>
        </div>
      )}

      {/* Live Pipeline Progress */}
      {generating && liveStatusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#d5ddfb] bg-[#eef2ff] px-3.5 py-2 text-xs text-[#3538cd] flex items-center gap-2.5"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-[#3538cd] animate-pulse shrink-0"
          />
          <span>{liveStatusMessage}</span>
        </div>
      )}

      {/* API Result / Fallback Notice */}
      {!generating && apiMessage && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-3.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${bannerTone(apiMessageKind)}`}
        >
          <span>{apiMessage}</span>
          {!hasAnyKey && !showSettings && (
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="underline font-semibold shrink-0 cursor-pointer"
            >
              Add BYOK key
            </button>
          )}
        </div>
      )}

      {/* Single Unified Zero-Key Preset Bar (Vocal Examples + Text Presets) */}
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6e7382] mr-0.5">
          Presets
        </span>

        {VOCAL_PRESETS.map((vp) => {
          const active = activeCaseId === vp.caseId;
          return (
            <button
              key={vp.caseId}
              type="button"
              onClick={() => onSelectPreset(vp.caseId)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium border transition-colors cursor-pointer ${
                active
                  ? "bg-[#0d0d0f] text-white border-[#0d0d0f]"
                  : "bg-white hover:border-[#0d0d0f]/40 border-[#e4e6ee] text-[#373a45]"
              }`}
            >
              <svg
                aria-hidden="true"
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke={active ? "#ff5303" : "currentColor"}
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              </svg>
              <span>{vp.label}</span>
            </button>
          );
        })}

        <span aria-hidden="true" className="text-[#cdd1df] mx-0.5 select-none">
          ·
        </span>
        <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8a8fa0]">Game SFX</span>
        {SFX_LIBRARY.map((c) => (
          <PresetChip key={c.id} label={c.title} active={activeCaseId === c.id} onClick={() => onSelectPreset(c.id)} />
        ))}

        <span aria-hidden="true" className="text-[#cdd1df] mx-0.5 select-none">
          ·
        </span>
        <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8a8fa0]">Foley &amp; sci-fi</span>
        {textPresets.map((c) => (
          <PresetChip
            key={c.id}
            active={activeCaseId === c.id}
            onClick={() => onSelectPreset(c.id)}
            label={c.title
              .replace(/^Laser Ricochet in a Wet Cave$/i, "Cave Laser")
              .replace(/^Footstep on Fresh Snow$/i, "Snow Step")
              .replace(/^Wooden Chess Piece on Marble$/i, "Wood Chess")
              .replace(/^Sci-Fi UI Confirmation Chime$/i, "UI Chime")
              .replace(/^Rain on a Tin Roof$/i, "Tin Rain")
              .replace(/^Retro 8-Bit Explosion$/i, "8-Bit Boom")}
          />
        ))}

        <Link
          href="/lab"
          className="ml-auto text-xs font-semibold text-[#0d0d0f] hover:text-[#ff5303] transition-colors whitespace-nowrap"
        >
          Test Lab →
        </Link>
      </div>
    </section>
  );
}
