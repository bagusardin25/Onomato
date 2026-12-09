"use client";

import { useMemo, useState } from "react";
import type { Patch, PatchNode } from "@/lib/dsp/runtime";
import { SOURCE_NODE_TYPES } from "@/lib/schema/patch";

interface NodeGraphViewProps {
  patch: Patch;
}

interface PositionedNode {
  id: string;
  label: string;
  type: string;
  family: "source" | "process" | "fx" | "lfo" | "master";
  x: number;
  y: number;
  bindings: string[];
  node?: PatchNode;
}

const NODE_W = 108;
const NODE_H = 42;

function bindingShortLabel(source: string): string {
  switch (source.toLowerCase()) {
    case "envelope":
      return "ENV";
    case "pitch":
      return "PITCH";
    case "centroid":
      return "TONE";
    case "onsets":
      return "ONSET";
    default:
      return source.toUpperCase().slice(0, 5);
  }
}

function nodeFamily(type: string): PositionedNode["family"] {
  if (type === "master") return "master";
  if (type === "lfo") return "lfo";
  if (type === "delay" || type === "reverb" || type === "panner") return "fx";
  if (SOURCE_NODE_TYPES.includes(type as PatchNode["type"])) return "source";
  return "process";
}

function familyStyles(family: PositionedNode["family"]) {
  switch (family) {
    case "source":
      return {
        fill: "#fff5f0",
        stroke: "#ff5303",
        title: "#0d0d0f",
        sub: "#b83900",
      };
    case "process":
      return {
        fill: "#f4f6fb",
        stroke: "#94a3b8",
        title: "#0d0d0f",
        sub: "#4f5361",
      };
    case "fx":
      return {
        fill: "#edf9f2",
        stroke: "#22c55e",
        title: "#0d0d0f",
        sub: "#0d6838",
      };
    case "lfo":
      return {
        fill: "#f4f3ff",
        stroke: "#7c3aed",
        title: "#0d0d0f",
        sub: "#5b21b6",
      };
    case "master":
      return {
        fill: "#0d0d0f",
        stroke: "#0d0d0f",
        title: "#ffffff",
        sub: "#a1a1aa",
      };
  }
}

export function NodeGraphView({ patch }: NodeGraphViewProps) {
  const [viewMode, setViewMode] = useState<"graph" | "list">("graph");
  const [selectedId, setSelectedId] = useState<string | null>(patch.nodes[0]?.id ?? null);

  const layout = useMemo(() => {
    const audioNodes = patch.nodes.filter((n) => n.type !== "lfo");
    const lfoNodes = patch.nodes.filter((n) => n.type === "lfo");

    const depth = new Map<string, number>();
    for (const n of audioNodes) depth.set(n.id, 0);
    for (let iter = 0; iter < audioNodes.length + 2; iter++) {
      for (const c of patch.connections) {
        if (c.to === "master") continue;
        const dFrom = depth.get(c.from) ?? 0;
        const dTo = depth.get(c.to) ?? 0;
        if (dFrom + 1 > dTo) depth.set(c.to, dFrom + 1);
      }
    }
    const maxCol = Math.max(0, ...depth.values()) + 1;
    depth.set("master", maxCol);

    const columns = new Map<number, { id: string; node?: PatchNode }[]>();
    for (const n of audioNodes) {
      const col = depth.get(n.id) ?? 0;
      if (!columns.has(col)) columns.set(col, []);
      columns.get(col)!.push({ id: n.id, node: n });
    }
    columns.set(maxCol, [{ id: "master" }]);

    const colGap = 132;
    const rowGap = 58;
    const padX = 14;
    const padY = 18;

    const maxRows = Math.max(1, ...Array.from(columns.values()).map((c) => c.length));
    const mainHeight = maxRows * rowGap + padY;

    const nodes: PositionedNode[] = [];
    const byId = new Map<string, PositionedNode>();

    for (const [col, items] of columns.entries()) {
      const totalH = items.length * rowGap;
      const startY = padY + Math.max(0, (mainHeight - totalH) / 2);
      items.forEach((item, idx) => {
        const type = item.node ? item.node.type : "master";
        const binds = patch.bindings
          .filter((b) => b.targetNodeId === item.id)
          .map((b) => bindingShortLabel(b.source));
        const pn: PositionedNode = {
          id: item.id,
          label: item.id,
          type,
          family: nodeFamily(type),
          x: padX + col * colGap,
          y: startY + idx * rowGap,
          bindings: binds,
          node: item.node,
        };
        nodes.push(pn);
        byId.set(pn.id, pn);
      });
    }

    const lfoY = mainHeight + 16;
    lfoNodes.forEach((lfo, idx) => {
      const target = byId.get(lfo.targetNodeId);
      const pn: PositionedNode = {
        id: lfo.id,
        label: lfo.id,
        type: lfo.type,
        family: "lfo",
        x: target ? target.x : padX + idx * colGap,
        y: lfoY,
        bindings: [],
        node: lfo,
      };
      nodes.push(pn);
      byId.set(pn.id, pn);
    });

    const width = Math.max(380, padX * 2 + maxCol * colGap + NODE_W);
    const height = lfoNodes.length ? lfoY + NODE_H + 20 : mainHeight + 14;

    return { nodes, byId, width, height, lfoNodes };
  }, [patch]);

  const activeNode = patch.nodes.find((n) => n.id === selectedId) ?? patch.nodes[0] ?? null;

  return (
    <div aria-label="DSP node signal graph" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-[#5c6070] font-mono tabular-nums">
          {patch.nodes.length} nodes · {patch.connections.length} edges
        </span>

        <div className="inline-flex rounded-full bg-white border border-[#e4e6ee] p-0.5">
          <button
            type="button"
            onClick={() => setViewMode("graph")}
            aria-pressed={viewMode === "graph"}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
              viewMode === "graph"
                ? "bg-[#0d0d0f] text-white"
                : "text-[#5c6070] hover:text-[#0d0d0f]"
            }`}
          >
            Flow
          </button>
          <button
            type="button"
            onClick={() => setViewMode("list")}
            aria-pressed={viewMode === "list"}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
              viewMode === "list"
                ? "bg-[#0d0d0f] text-white"
                : "text-[#5c6070] hover:text-[#0d0d0f]"
            }`}
          >
            List
          </button>
        </div>
      </div>

      {viewMode === "graph" ? (
        <div className="bg-white border border-[#e4e6ee] rounded-xl overflow-x-auto p-2.5">
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label={`DSP signal flow with ${patch.nodes.length} audio nodes routed to master`}
            className="block w-full h-auto"
          >
            {/* Audio signal connections */}
            {patch.connections.map((c, idx) => {
              const from = layout.byId.get(c.from);
              const to = layout.byId.get(c.to);
              if (!from || !to) return null;
              const x1 = from.x + NODE_W;
              const y1 = from.y + NODE_H / 2;
              const x2 = to.x;
              const y2 = to.y + NODE_H / 2;
              const mx = (x1 + x2) / 2;
              return (
                <path
                  key={`${c.from}-${c.to}-${idx}`}
                  d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke="#c5cada"
                  strokeWidth="1.6"
                />
              );
            })}

            {/* LFO dashed modulation lines */}
            {layout.lfoNodes.map((lfo) => {
              const from = layout.byId.get(lfo.id);
              const to = layout.byId.get(lfo.targetNodeId);
              if (!from || !to) return null;
              return (
                <line
                  key={`lfo-${lfo.id}`}
                  x1={from.x + NODE_W / 2}
                  y1={from.y}
                  x2={to.x + NODE_W / 2}
                  y2={to.y + NODE_H}
                  stroke="#7c3aed"
                  strokeWidth="1.4"
                  strokeDasharray="4 3"
                />
              );
            })}

            {/* Nodes */}
            {layout.nodes.map((n) => {
              const style = familyStyles(n.family);
              const isSelected = activeNode?.id === n.id;
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x}, ${n.y})`}
                  onClick={() => n.node && setSelectedId(n.id)}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === " ") && n.node) {
                      e.preventDefault();
                      setSelectedId(n.id);
                    }
                  }}
                  role={n.node ? "button" : undefined}
                  tabIndex={n.node ? 0 : undefined}
                  aria-label={`${n.id} (${n.type})`}
                  className={n.node ? "cursor-pointer" : ""}
                >
                  <rect
                    width={NODE_W}
                    height={NODE_H}
                    rx="10"
                    fill={style.fill}
                    stroke={isSelected ? "#0d0d0f" : style.stroke}
                    strokeWidth={isSelected ? 2 : 1.2}
                  />
                  <text
                    x="10"
                    y="17"
                    fill={style.title}
                    fontSize="11"
                    fontWeight="600"
                    fontFamily="monospace"
                  >
                    {n.id.slice(0, 13)}
                  </text>
                  <text
                    x="10"
                    y="31"
                    fill={style.sub}
                    fontSize="9.5"
                    fontFamily="monospace"
                  >
                    {n.type.replace("_", " ").slice(0, 15)}
                  </text>
                  {n.bindings.length > 0 && (
                    <g transform={`translate(${NODE_W - 44}, -7)`}>
                      <rect width="42" height="14" rx="7" fill="#ff5303" />
                      <text
                        x="21"
                        y="10"
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="8"
                        fontWeight="700"
                        fontFamily="monospace"
                      >
                        {n.bindings[0].slice(0, 5)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      ) : (
        /* Accessible ordered text list alternative (PLAN §7) */
        <ol className="bg-white border border-[#e4e6ee] rounded-xl p-2.5 flex flex-col gap-1 text-xs font-mono">
          {patch.nodes.map((n, idx) => {
            const outs = patch.connections
              .filter((c) => c.from === n.id)
              .map((c) => c.to);
            const binds = patch.bindings
              .filter((b) => b.targetNodeId === n.id)
              .map((b) => `${b.source}×${b.depth.toFixed(1)}`);
            return (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(n.id)}
                  className={`w-full text-left rounded-lg px-2.5 py-1.5 transition-colors cursor-pointer ${
                    activeNode?.id === n.id
                      ? "bg-[#f4f5f9] text-[#0d0d0f]"
                      : "hover:bg-[#f8f9fc] text-[#4f5361]"
                  }`}
                >
                  <span className="text-[#8b90a0] mr-2">{idx + 1}.</span>
                  <span className="font-semibold text-[#0d0d0f]">{n.id}</span>{" "}
                  <span className="text-[#3538cd]">[{n.type}]</span>
                  {outs.length > 0 && (
                    <span className="text-[#6e7382]"> → {outs.join(", ")}</span>
                  )}
                  {n.type === "lfo" && (
                    <span className="text-[#7c3aed]">
                      {" "}
                      ~ {n.targetNodeId}.{n.targetParam}
                    </span>
                  )}
                  {binds.length > 0 && (
                    <span className="text-[#b83900]"> · voice: {binds.join(", ")}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {/* Selected Node Live Parameter Inspector */}
      {activeNode && (
        <div className="bg-white border border-[#e4e6ee] rounded-xl p-3.5 flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono font-semibold text-[#0d0d0f]">
              {activeNode.id}{" "}
              <span className="text-[#6e7382] font-normal">({activeNode.type})</span>
            </span>
            <span className="text-[11px] text-[#8b90a0]">Live parameters</span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums">
            {Object.entries(activeNode)
              .filter(([k]) => k !== "id" && k !== "type")
              .map(([k, v]) => (
                <div
                  key={k}
                  className="flex items-baseline justify-between gap-2 border-b border-[#eceef5] py-0.5"
                >
                  <span className="text-[#6e7382] truncate">{k}</span>
                  <span className="text-[#0d0d0f] font-medium truncate">
                    {Array.isArray(v)
                      ? `[${v.map((x) => (typeof x === "number" ? Number(x.toFixed(2)) : x)).join(",")}]`
                      : typeof v === "number"
                        ? Number(v.toFixed(3))
                        : String(v)}
                  </span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
