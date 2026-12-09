"use client";

import { useRef } from "react";
import type { Macro } from "@/lib/dsp/runtime";

interface MacroRackProps {
  macros: Macro[];
  values: Record<string, number>;
  onChange: (id: string, value: number) => void;
  onCommit?: () => void;
  hasSketch: boolean;
  voiceFollow: number;
  onVoiceFollowChange: (value: number) => void;
  onReset: () => void;
  renderMs: number | null;
}

export function MacroRack({
  macros,
  values,
  onChange,
  onCommit,
  hasSketch,
  voiceFollow,
  onVoiceFollowChange,
  onReset,
  renderMs,
}: MacroRackProps) {
  return (
    <section aria-label="Physical macro controls" className="editorial-card p-5 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="text-sm font-bold tracking-tight text-[#0d0d0f]">Sound Controls</h2>
          {renderMs !== null && (
            <span className="text-[11px] font-mono text-[#6e7382] tabular-nums">
              {renderMs.toFixed(0)} ms local
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onReset}
          className="rounded-full px-3 py-1 text-xs font-medium text-[#5c6070] hover:text-[#0d0d0f] hover:bg-white transition-colors cursor-pointer"
        >
          Reset
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
        {hasSketch && (
          <RotaryKnob
            label="Voice Follow"
            value={voiceFollow}
            defaultValue={1}
            accent="vermilion"
            hint="0% ignore · 100% follow"
            onChange={onVoiceFollowChange}
            onCommit={onCommit}
          />
        )}
        {macros.map((m) => {
          const val = values[m.id] ?? m.value;
          const targetHint = m.targets
            .slice(0, 2)
            .map((t) => `${t.nodeId}.${t.param}`)
            .join(", ");
          return (
            <RotaryKnob
              key={m.id}
              label={m.label}
              value={val}
              defaultValue={m.value}
              accent="ink"
              hint={targetHint}
              onChange={(v) => onChange(m.id, v)}
              onCommit={onCommit}
            />
          );
        })}
      </div>

      <p className="text-[11px] text-[#8b90a0]">
        Drag vertically, double-click to reset, or use Arrow / PageUp / Home keys.
      </p>
    </section>
  );
}

interface RotaryKnobProps {
  label: string;
  value: number;
  defaultValue: number;
  accent: "ink" | "vermilion";
  hint: string;
  onChange: (value: number) => void;
  onCommit?: () => void;
}

function polarToCartesian(cx: number, cy: number, r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180;
  // Rounded so server (Node) and browser trig agree exactly; otherwise hydration warns on the last digit.
  return { x: Math.round((cx + r * Math.cos(rad)) * 1000) / 1000, y: Math.round((cy + r * Math.sin(rad)) * 1000) / 1000 };
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
  const s = polarToCartesian(cx, cy, r, startDeg);
  const e = polarToCartesian(cx, cy, r, endDeg);
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
}

function RotaryKnob({
  label,
  value,
  defaultValue,
  accent,
  hint,
  onChange,
  onCommit,
}: RotaryKnobProps) {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);
  const clamped = Math.max(0, Math.min(1, value));
  const pct = Math.round(clamped * 100);
  const startDeg = -135;
  const endDeg = 135;
  const currentDeg = startDeg + clamped * (endDeg - startDeg);
  const strokeColor = accent === "vermilion" ? "#ff5303" : "#0d0d0f";

  const clamp01 = (v: number) => Math.max(0, Math.min(1, Math.round(v * 1000) / 1000));

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const fine = e.shiftKey ? 0.01 : 0.02;
    let next: number | null = null;
    if (e.key === "ArrowUp" || e.key === "ArrowRight") next = clamp01(clamped + fine);
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = clamp01(clamped - fine);
    else if (e.key === "PageUp") next = clamp01(clamped + 0.1);
    else if (e.key === "PageDown") next = clamp01(clamped - 0.1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 1;
    if (next !== null) {
      e.preventDefault();
      onChange(next);
      onCommit?.();
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVal: clamped };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const next = clamp01(dragRef.current.startVal + dy / 140);
    onChange(next);
  };

  const handlePointerUp = () => {
    if (dragRef.current) {
      dragRef.current = null;
      onCommit?.();
    }
  };

  const indicatorInner = polarToCartesian(36, 36, 8, currentDeg);
  const indicatorOuter = polarToCartesian(36, 36, 17, currentDeg);

  return (
    <div className="bg-white border border-[#e4e6ee] hover:border-[#cdd1df] rounded-2xl p-3 flex flex-col items-center gap-1.5 select-none transition-colors">
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={`${pct}% (${hint})`}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => {
          onChange(defaultValue);
          onCommit?.();
        }}
        className="relative cursor-ns-resize rounded-full p-0.5 touch-none"
        title={`${label}: ${pct}% (${hint}) — drag vertically or double-click to reset`}
      >
        <svg width="68" height="68" viewBox="0 0 72 72" aria-hidden="true">
          {/* Minimalist track arc */}
          <path
            d={arcPath(36, 36, 28, startDeg, endDeg)}
            fill="none"
            stroke="#e8eaf0"
            strokeWidth="4"
            strokeLinecap="round"
          />
          {/* Active arc */}
          {clamped > 0.005 && (
            <path
              d={arcPath(36, 36, 28, startDeg, currentDeg)}
              fill="none"
              stroke={strokeColor}
              strokeWidth="4"
              strokeLinecap="round"
            />
          )}
          {/* Crisp flat architectural dial */}
          <circle
            cx="36"
            cy="36"
            r="20"
            fill="#f8f9fc"
            stroke="#e4e6ee"
            strokeWidth="1.2"
          />
          <line
            x1={indicatorInner.x}
            y1={indicatorInner.y}
            x2={indicatorOuter.x}
            y2={indicatorOuter.y}
            stroke={strokeColor}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div className="text-center w-full">
        <div className="text-xs font-semibold text-[#0d0d0f] truncate">{label}</div>
        <div className="text-[11px] font-mono text-[#6e7382] tabular-nums">{pct}%</div>
      </div>
    </div>
  );
}
