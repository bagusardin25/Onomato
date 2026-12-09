import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GEMINI_CHAIN } from "@/lib/llm/providers";
import { OfflineAudioContext } from "node-web-audio-api";
import { runSynthesisLoop, type LoopProgressEvent } from "@/lib/pipeline/loop";
import { applyMacros } from "@/lib/dsp/runtime";
import { getCase, getSketchFixture } from "@/lib/presets/catalog";
import {
  criticByokLimiter,
  criticServerLimiter,
  synthByokLimiter,
  synthServerLimiter,
} from "@/lib/llm/rate-limit";

(globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }).OfflineAudioContext =
  OfflineAudioContext;

const mockGenerateText = vi.fn();

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: (...args: unknown[]) => mockGenerateText(...args),
  };
});

import { POST as generatePOST } from "@/app/api/generate/route";
import { POST as repairPOST } from "@/app/api/repair/route";
import { POST as criticPOST } from "@/app/api/critic/route";

/** Route fetch calls directly to the real Next.js App Router POST handlers. */
function makeInProcessFetch(inspector?: (url: string, body: Record<string, unknown>) => void): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (inspector && typeof init?.body === "string") {
      inspector(url, JSON.parse(init.body) as Record<string, unknown>);
    }
    const req = new Request(`http://localhost:3000${url}`, {
      method: init?.method ?? "POST",
      headers: init?.headers,
      body: init?.body,
    });
    if (url === "/api/generate") return generatePOST(req);
    if (url === "/api/repair") return repairPOST(req);
    if (url === "/api/critic") return criticPOST(req);
    return new Response(JSON.stringify({ error: "Not Found" }), { status: 404 });
  }) as typeof fetch;
}

const VALID_LASER_CASE = getCase("laser-cave")!;
const VALID_PEW_CASE = getCase("vocal-pew")!;
const PEW_FIXTURE = getSketchFixture("pew");
const WHISPER_FIXTURE = getSketchFixture("whisper");

const LASER_TARGET = {
  durationRangeSec: [0.1, 3.2] as [number, number],
  attackClass: "transient" as const,
  spectralClass: "bright" as const,
  characterClass: "tonal" as const,
};

describe("Stage 3 Integration: closed-loop synthesis, auto-repair & blind critic", () => {
  beforeEach(() => {
    mockGenerateText.mockReset();
    synthServerLimiter.reset();
    synthByokLimiter.reset();
    criticServerLimiter.reset();
    criticByokLimiter.reset();
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = "AIzaTestKeyForIntegration12345";
  });

  it("text-only mode: generates, renders offline, and passes Gates A–C on Iteration #1", async () => {
    mockGenerateText.mockResolvedValueOnce({
      output: {
        patch: VALID_LASER_CASE.patch,
        acousticTarget: LASER_TARGET,
        designNotes: "FM laser sweeps through slapback delay and cave reverb.",
        isFundamentalLimit: false,
      },
    });

    const events: LoopProgressEvent[] = [];
    const res = await runSynthesisLoop({
      prompt: "Laser ricochet in a wet cave",
      fetchFn: makeInProcessFetch(),
      onProgress: (ev) => events.push(ev),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.verifyResult.report.pass).toBe(true);
    expect(res.verifyResult.buffer).not.toBeNull();
    expect(res.trace).toHaveLength(1);
    expect(res.trace[0].kind).toBe("generate");
    expect(res.trace[0].pass).toBe(true);
    expect(res.verifyResult.report.gates.find((g) => g.gate === "D")?.skipped).toBe(true);
    expect(events.map((e) => e.stage)).toContain("generating");
    expect(events.map((e) => e.stage)).toContain("verifying");
    expect(events[events.length - 1].stage).toBe("done");
  });

  it("voice+text mode: catches Gate B/D failures on Iter #1 & #2, auto-repairs to PASS on Iter #3 with dry/pre-FX pass, and never leaks raw audio", async () => {
    // Iter 1: Silent (mismatched bandpass) & missing contour bindings -> fails Gate B & Gate D
    const brokenIter1 = {
      name: "Broken Vocal Laser",
      durationSec: 1.9,
      nodes: [
        { id: "osc1", type: "oscillator" as const, waveform: "sine" as const, freqStart: 90, freqEnd: 85, startSec: 0, durationSec: 1.6, level: 0.01 },
        { id: "bp", type: "biquad_filter" as const, filterType: "bandpass" as const, freqStart: 7500, freqEnd: 7500, q: 16 },
      ],
      connections: [
        { from: "osc1", to: "bp" },
        { from: "bp", to: "master" },
      ],
      macros: [
        { id: "pitch", label: "Pitch", value: 0.5, targets: [{ nodeId: "osc1", param: "freqStart", min: 60, max: 140, curve: "linear" as const }] },
      ],
      bindings: [],
    };

    // Iter 2: Contour bindings fixed, but extreme clipping gain -> fails Gate B clipping
    const clippingIter2 = {
      ...VALID_PEW_CASE.patch,
      nodes: VALID_PEW_CASE.patch.nodes.map((n) =>
        n.id === "bus" ? { ...n, peakGain: 8 } : n.id === "fm1" ? { ...n, level: 1.8 } : n,
      ),
    };

    // Iter 3: Clean verified vocal sketch laser with delay + reverb -> passes Gates A–D via dry/pre-FX pass
    const cleanIter3 = VALID_PEW_CASE.patch;

    mockGenerateText
      .mockResolvedValueOnce({
        output: {
          patch: brokenIter1,
          acousticTarget: LASER_TARGET,
          designNotes: "Initial attempt.",
          isFundamentalLimit: false,
        },
      })
      .mockResolvedValueOnce({
        output: {
          patch: clippingIter2,
          acousticTarget: LASER_TARGET,
          designNotes: "Added contour bindings and raised gain.",
          isFundamentalLimit: false,
        },
      })
      .mockResolvedValueOnce({
        output: {
          patch: cleanIter3,
          acousticTarget: LASER_TARGET,
          designNotes: "Reduced bus gain for clean headroom while preserving vocal contours.",
          isFundamentalLimit: false,
        },
      });

    const sentPayloads: { url: string; body: Record<string, unknown> }[] = [];
    const stages: string[] = [];

    const res = await runSynthesisLoop({
      prompt: "Laser ricochet",
      sketch: PEW_FIXTURE.sketch,
      runtimeSketch: PEW_FIXTURE.runtimeSketch,
      fetchFn: makeInProcessFetch((url, body) => sentPayloads.push({ url, body })),
      onProgress: (ev) => stages.push(ev.stage),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 1 generate + 2 repairs = 3 iterations total
    expect(res.trace).toHaveLength(3);
    expect(res.trace[0].pass).toBe(false);
    expect(res.trace[0].failedGates).toContain("B");
    expect(res.trace[0].failedGates).toContain("D");
    expect(res.trace[1].pass).toBe(false);
    expect(res.trace[1].failedGates).toContain("B");
    expect(res.trace[2].pass).toBe(true);
    expect(res.verifyResult.report.pass).toBe(true);

    // Gate D used dry/pre-FX pass
    const gateD = res.verifyResult.report.gates.find((g) => g.gate === "D");
    expect(gateD?.pass).toBe(true);
    expect(gateD?.note).toContain("dry/pre-FX");

    // Privacy invariant: only compact sketchSummary sent; patch.sketch stripped before /api/repair
    expect(sentPayloads.map((p) => p.url)).toEqual(["/api/generate", "/api/repair", "/api/repair"]);
    expect(sentPayloads[0].body.sketchSummary).toBeTruthy();
    expect((sentPayloads[1].body.patch as Record<string, unknown>).sketch).toBeNull();
    expect(sentPayloads[1].body.iteration).toBe(1);
    expect(sentPayloads[2].body.iteration).toBe(2);
    expect(stages).toContain("repairing");
    expect(stages[stages.length - 1]).toBe("done");
  });

  it("voice-only mode (empty text prompt): generates valid synth using LLM-declared target + Gate D", async () => {
    mockGenerateText.mockResolvedValueOnce({
      output: {
        patch: VALID_PEW_CASE.patch,
        acousticTarget: {
          durationRangeSec: [0.4, 2.5],
          attackClass: "transient",
          spectralClass: "bright",
          characterClass: "tonal",
        },
        designNotes: "Voice-only melodic synth mapped to vocal contour.",
        isFundamentalLimit: false,
      },
    });

    const res = await runSynthesisLoop({
      prompt: "",
      sketch: PEW_FIXTURE.sketch,
      runtimeSketch: PEW_FIXTURE.runtimeSketch,
      fetchFn: makeInProcessFetch(),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.verifyResult.report.pass).toBe(true);
    expect(res.verifyResult.report.targetSource).toBe("llm");
    expect(res.verifyResult.report.gates.find((g) => g.gate === "D")?.pass).toBe(true);
  });

  it("stops auto-repair early when noisy/whispered vocal input fails Gate D sketch_snr (no wasted repair calls)", async () => {
    mockGenerateText.mockResolvedValueOnce({
      output: {
        patch: VALID_PEW_CASE.patch,
        acousticTarget: LASER_TARGET,
        designNotes: "Laser attempt from noisy sketch.",
        isFundamentalLimit: false,
      },
    });

    const calledUrls: string[] = [];
    const res = await runSynthesisLoop({
      prompt: "Laser ricochet",
      sketch: WHISPER_FIXTURE.sketch,
      runtimeSketch: WHISPER_FIXTURE.runtimeSketch,
      fetchFn: makeInProcessFetch((url) => calledUrls.push(url)),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Must only call /api/generate — zero wasted /api/repair calls
    expect(calledUrls).toEqual(["/api/generate"]);
    expect(res.trace).toHaveLength(1);
    expect(res.trace[0].note).toContain("SNR");
    expect(res.warning).toContain("SNR");
  });

  it("2-stage blind Audio Critic: score < 7 triggers 1 targeted refinement and exposes Before/After audio", async () => {
    const refinedPatch = {
      ...VALID_LASER_CASE.patch,
      name: "Refined Laser Ricochet",
    };

    mockGenerateText
      // 1. /api/generate
      .mockResolvedValueOnce({
        output: {
          patch: VALID_LASER_CASE.patch,
          acousticTarget: LASER_TARGET,
          designNotes: "First verified laser.",
          isFundamentalLimit: false,
        },
      })
      // 2. /api/critic Stage 1 (blind)
      .mockResolvedValueOnce({
        output: {
          soundsLike: "a short electronic chirp without much cave echo",
          characterTags: ["electronic", "short", "dry"],
          confidence: 0.85,
        },
      })
      // 3. /api/critic Stage 2 (diagnosis, score 5 < 7)
      .mockResolvedValueOnce({
        output: {
          score: 5,
          blindMatch: false,
          gapDiagnosis: "Reverb tail feels too subtle for a wet cave.",
          dspFixes: ["Increase reverb wetMix from 0.38 to 0.5"],
          isFundamentalLimit: false,
        },
      })
      // 4. /api/repair (1 targeted critic refinement)
      .mockResolvedValueOnce({
        output: {
          patch: refinedPatch,
          acousticTarget: LASER_TARGET,
          designNotes: "Boosted cave reverb wetness per blind critic.",
          isFundamentalLimit: false,
        },
      });

    const calledUrls: string[] = [];
    const res = await runSynthesisLoop({
      prompt: "Laser ricochet in a wet cave",
      useCritic: true,
      fetchFn: makeInProcessFetch((url) => calledUrls.push(url)),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(calledUrls).toEqual(["/api/generate", "/api/critic", "/api/repair"]);
    expect(res.critic?.status).toBe("ok");
    expect(res.critic?.score).toBe(5);
    expect(res.critic?.triggeredRefinement).toBe(true);
    expect(res.critic?.refinementAdopted).toBe(true);
    expect(res.beforeRefinement).not.toBeNull();
    expect(res.beforeRefinement?.buffer).not.toBeNull();
    expect(res.beforeRefinement?.score).toBe(5);
    expect(res.patch.name).toBe("Refined Laser Ricochet");
    expect(res.trace).toHaveLength(2);
    expect(res.trace[1].kind).toBe("critic-refine");
    expect(res.trace[1].pass).toBe(true);
  });

  it("2-stage blind Audio Critic: keeps pre-refinement patch when refinement regresses Gate B", async () => {
    const regressedPatch = {
      ...VALID_LASER_CASE.patch,
      name: "Regressed Silent Laser",
      nodes: VALID_LASER_CASE.patch.nodes.map((n) =>
        n.type === "fm_operator" || n.type === "oscillator" ? { ...n, level: 0.0001 } : n,
      ),
    };

    mockGenerateText
      .mockResolvedValueOnce({
        output: {
          patch: VALID_LASER_CASE.patch,
          acousticTarget: LASER_TARGET,
          designNotes: "First verified laser.",
          isFundamentalLimit: false,
        },
      })
      .mockResolvedValueOnce({
        output: { soundsLike: "soft laser beep", characterTags: ["tonal"], confidence: 0.7 },
      })
      .mockResolvedValueOnce({
        output: {
          score: 6,
          blindMatch: true,
          gapDiagnosis: "Could be punchier.",
          dspFixes: ["Sharpen transient"],
          isFundamentalLimit: false,
        },
      })
      .mockResolvedValueOnce({
        output: {
          patch: regressedPatch,
          acousticTarget: LASER_TARGET,
          designNotes: "Over-attenuated levels.",
          isFundamentalLimit: false,
        },
      });

    const res = await runSynthesisLoop({
      prompt: "Laser ricochet in a wet cave",
      useCritic: true,
      fetchFn: makeInProcessFetch(),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.critic?.refinementAdopted).toBe(false);
    expect(res.beforeRefinement).toBeNull();
    expect(res.patch.name).toBe("Laser Ricochet in a Wet Cave");
    expect(res.verifyResult.report.pass).toBe(true);
  });

  it("2-stage blind Audio Critic: degrades gracefully on timeout & skips refine on fundamental limits", async () => {
    // Subtest 1: timeout
    mockGenerateText
      .mockResolvedValueOnce({
        output: {
          patch: VALID_LASER_CASE.patch,
          acousticTarget: LASER_TARGET,
          designNotes: "Laser.",
          isFundamentalLimit: false,
        },
      })
;
    // Every model in the Gemini failover chain times out
    for (let i = 0; i < DEFAULT_GEMINI_CHAIN.length; i++) {
      mockGenerateText.mockRejectedValueOnce(new Error("The operation was aborted due to timeout"));
    }

    const resTimeout = await runSynthesisLoop({
      prompt: "Laser ricochet in a wet cave",
      useCritic: true,
      fetchFn: makeInProcessFetch(),
    });

    expect(resTimeout.ok).toBe(true);
    if (!resTimeout.ok) return;
    expect(resTimeout.verifyResult.report.pass).toBe(true);
    expect(resTimeout.critic?.status).toBe("timeout");
    expect(resTimeout.trace).toHaveLength(1);

    // Subtest 2: fundamental limit flagged by critic -> no refinement call
    mockGenerateText.mockReset();
    mockGenerateText
      .mockResolvedValueOnce({
        output: {
          patch: VALID_LASER_CASE.patch,
          acousticTarget: LASER_TARGET,
          designNotes: "Best effort.",
          isFundamentalLimit: false,
        },
      })
      .mockResolvedValueOnce({
        output: { soundsLike: "robotic synth buzz", characterTags: ["synthetic"], confidence: 0.9 },
      })
      .mockResolvedValueOnce({
        output: {
          score: 2,
          blindMatch: false,
          gapDiagnosis: "Cannot synthesize intelligible human speech with pure Web Audio oscillators.",
          dspFixes: [],
          isFundamentalLimit: true,
        },
      });

    const calledUrls: string[] = [];
    const resLimit = await runSynthesisLoop({
      prompt: "A human voice clearly saying 'Hello world'",
      useCritic: true,
      fetchFn: makeInProcessFetch((url) => calledUrls.push(url)),
    });

    expect(resLimit.ok).toBe(true);
    if (!resLimit.ok) return;
    expect(resLimit.isFundamentalLimit).toBe(true);
    expect(calledUrls).toEqual(["/api/generate", "/api/critic"]);
  });

  it("a wrong knob default can no longer silence the design (knobs start where the design is)", async () => {
    // Live models often send a knob 'value' that contradicts the params they wrote. Before, that
    // default was applied on play and here muted every source. Now the knob starts at the
    // designed position and an untouched knob changes nothing.
    const silentMacroPatch = {
      ...VALID_LASER_CASE.patch,
      macros: [
        {
          id: "mute_bug",
          label: "Level",
          value: 0,
          targets: [
            { nodeId: "fm1", param: "level", min: 0, max: 0.5, curve: "linear" as const },
            { nodeId: "osc1", param: "level", min: 0, max: 0.3, curve: "linear" as const },
            { nodeId: "fm2", param: "level", min: 0, max: 0.3, curve: "linear" as const },
          ],
        },
      ],
    };

    mockGenerateText.mockResolvedValueOnce({
      output: {
        patch: silentMacroPatch,
        acousticTarget: LASER_TARGET,
        designNotes: "Macro default contradicts the source levels.",
        isFundamentalLimit: false,
      },
    });

    const res = await runSynthesisLoop({
      prompt: "Laser ricochet in a wet cave",
      fetchFn: makeInProcessFetch(),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.trace).toHaveLength(1);
    expect(res.trace[0].pass).toBe(true);
    const fm1 = res.patch.nodes.find((n) => n.id === "fm1") as { level: number };
    const knob = res.patch.macros.find((m) => m.id === "mute_bug")!;
    expect(knob.value).toBeCloseTo(fm1.level / 0.5, 2);
    // Moving the knob still takes over every target (Studio and JS export share applyMacros).
    const moved = applyMacros(res.patch, { mute_bug: 0 });
    for (const id of ["fm1", "osc1", "fm2"]) {
      expect((moved.nodes.find((n) => n.id === id) as { level: number }).level).toBe(0);
    }
  });

  it("handles missing API key, offline/API-disabled errors, and AbortController cleanly", async () => {
    // 1. Missing API key -> NO_API_KEY + zeroKeyFallback
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    const resNoKey = await runSynthesisLoop({
      prompt: "Footstep on fresh snow",
      fetchFn: makeInProcessFetch(),
    });
    expect(resNoKey.ok).toBe(false);
    if (!resNoKey.ok) {
      expect(resNoKey.code).toBe("NO_API_KEY");
      expect(resNoKey.zeroKeyFallback).toBe(true);
    }

    // 2. Network / API disabled -> NETWORK_ERROR + zeroKeyFallback
    const resOffline = await runSynthesisLoop({
      prompt: "Footstep on fresh snow",
      fetchFn: (async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    });
    expect(resOffline.ok).toBe(false);
    if (!resOffline.ok) {
      expect(resOffline.code).toBe("NETWORK_ERROR");
      expect(resOffline.zeroKeyFallback).toBe(true);
    }

    // 3. Cancellation via AbortController -> ABORTED
    const ctrl = new AbortController();
    ctrl.abort();
    const resAborted = await runSynthesisLoop({
      prompt: "Footstep on fresh snow",
      signal: ctrl.signal,
      fetchFn: (async (_u: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal?.aborted) {
          const e = new Error("Aborted");
          e.name = "AbortError";
          throw e;
        }
        return new Response("{}");
      }) as typeof fetch,
    });
    expect(resAborted.ok).toBe(false);
    if (!resAborted.ok) {
      expect(resAborted.code).toBe("ABORTED");
    }
  });
});
