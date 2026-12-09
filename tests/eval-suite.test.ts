import { describe, expect, it, vi } from "vitest";
import { OfflineAudioContext } from "node-web-audio-api";
import frozenPromptsRaw from "../eval/prompts.json";
import listeningTestRaw from "../eval/listening-test.json";
import {
  extractGateDMetrics,
  runOfflinePresetBaseline,
} from "@/lib/eval/baseline-runner";
import {
  canonicalPromptsJson,
  computeEvalSummary,
  runFrozenEval,
  sha256Hex,
  type EvalPromptDataset,
  type EvalPromptOutcome,
} from "@/lib/eval/eval-runner";
import {
  BLIND_ID_ITEMS,
  getListeningProtocolMeta,
  resolveListeningPatch,
} from "@/lib/eval/listening-config";
import {
  aggregateListeningTallies,
  binomialUpperTailP,
  ParticipantTallySchema,
  type ParticipantTally,
} from "@/lib/eval/listening-tally";
import { getCase, LAB_CASES } from "@/lib/presets/catalog";

(globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }).OfflineAudioContext =
  OfflineAudioContext;

const FROZEN = frozenPromptsRaw as EvalPromptDataset;

describe("Stage 4 Evaluation: frozen 30-prompt set, baseline & listening tally", () => {
  it("eval/prompts.json contains 30 unique, balanced, held-out prompts with deterministic SHA-256", async () => {
    expect(FROZEN.prompts).toHaveLength(30);
    const ids = new Set(FROZEN.prompts.map((p) => p.id));
    expect(ids.size).toBe(30);

    const promptsLower = new Set(FROZEN.prompts.map((p) => p.prompt.trim().toLowerCase()));
    expect(promptsLower.size).toBe(30);

    // Balanced 6 per category
    const counts: Record<string, number> = {};
    for (const p of FROZEN.prompts) counts[p.category] = (counts[p.category] ?? 0) + 1;
    expect(counts).toEqual({ foley: 6, ui: 6, scifi: 6, ambient: 6, abstract: 6 });

    // Held-out: zero verbatim overlap with the 15 Lab preset prompts
    const labPrompts = new Set(LAB_CASES.map((c) => c.prompt.trim().toLowerCase()));
    for (const p of FROZEN.prompts) {
      expect(labPrompts.has(p.prompt.trim().toLowerCase())).toBe(false);
    }

    const h1 = await sha256Hex(canonicalPromptsJson(FROZEN));
    const h2 = await sha256Hex(canonicalPromptsJson(FROZEN));
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
  });

  it("computeEvalSummary aggregates pass rates over completed prompts, reporting API errors apart", () => {
    const outcomes: EvalPromptOutcome[] = [
      {
        id: "f01",
        category: "foley",
        prompt: "p1",
        ok: true,
        latencyMs: 1200,
        iteration1Pass: true,
        finalPass: true,
        repairCount: 0,
        targetSource: "rule",
        ruleId: "footstep",
        iteration1Gates: [],
        finalGates: [
          { gate: "A", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "B", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "C", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "D", pass: true, skipped: true, failedChecks: [], diagnostics: [] },
        ],
        failedDiagnostics: [],
        trace: [],
        critic: { status: "ok", score: 8, blindMatch: true, blindSoundsLike: "footstep" },
      },
      {
        id: "u01",
        category: "ui",
        prompt: "p2",
        ok: true,
        latencyMs: 2800,
        iteration1Pass: false,
        finalPass: true,
        repairCount: 2,
        targetSource: "rule",
        ruleId: "click_ui",
        iteration1Gates: [],
        finalGates: [
          { gate: "A", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "B", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "C", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "D", pass: true, skipped: true, failedChecks: [], diagnostics: [] },
        ],
        failedDiagnostics: [],
        trace: [],
        critic: { status: "ok", score: 7, blindMatch: false, blindSoundsLike: "tap" },
      },
      {
        id: "x01",
        category: "abstract",
        prompt: "p3",
        ok: true,
        latencyMs: 3500,
        iteration1Pass: false,
        finalPass: false,
        repairCount: 3,
        targetSource: "llm",
        ruleId: null,
        iteration1Gates: [],
        finalGates: [
          { gate: "A", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "B", pass: true, skipped: false, failedChecks: [], diagnostics: [] },
          { gate: "C", pass: false, skipped: false, failedChecks: ["attack"], diagnostics: ["bad attack"] },
          { gate: "D", pass: true, skipped: true, failedChecks: [], diagnostics: [] },
        ],
        failedDiagnostics: ["bad attack"],
        trace: [],
        critic: null,
      },
      {
        id: "a01",
        category: "ambient",
        prompt: "p4",
        ok: false,
        error: "RATE_LIMITED: 429",
        latencyMs: 100,
        iteration1Pass: false,
        finalPass: false,
        repairCount: 0,
        targetSource: "none",
        ruleId: null,
        iteration1Gates: [],
        finalGates: [],
        failedDiagnostics: ["429"],
        trace: [],
        critic: null,
      },
    ];

    const s = computeEvalSummary(outcomes);
    expect(s.total).toBe(4);
    expect(s.completed).toBe(3);
    expect(s.apiErrors).toBe(1);
    expect(s.interrupted).toBe(0);
    expect(s.iteration1PassCount).toBe(1);
    expect(s.iteration1PassRate).toBe(33.3);
    expect(s.finalPassCount).toBe(2);
    expect(s.finalPassRate).toBe(66.7);
    expect(s.byCategory.ambient.total).toBe(0);
    expect(s.meanRepairIterations).toBe(1.67);
    expect(s.perGateFailCounts).toEqual({ A: 0, B: 0, C: 1, D: 0 });
    expect(s.criticEvaluatedCount).toBe(2);
    expect(s.criticBlindMatchCount).toBe(1);
    expect(s.criticBlindMatchRate).toBe(50);
  });

  it("runFrozenEval executes end-to-end with reproducibility metadata and real offline rendering", async () => {
    const snowPatch = getCase("snow-footstep")!.patch;
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          patch: snowPatch,
          acousticTarget: {
            durationRangeSec: [0.08, 0.9],
            attackClass: "transient",
            spectralClass: "broadband",
            characterClass: "percussive",
          },
          designNotes: "Granular gravel crunch.",
          isFundamentalLimit: false,
          provider: "google",
          modelId: "gemini-3.5-flash",
          latencyMs: 120,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await runFrozenEval({
      dataset: FROZEN,
      gitSha: "abc1234",
      limit: 1,
      fetchFn: mockFetch,
    });

    expect(result.schemaVersion).toBe("1.0");
    expect(result.gitSha).toBe("abc1234");
    expect(result.promptsSha256).toHaveLength(64);
    expect(result.modelId).toBe("gemini-3.5-flash");
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0].ok).toBe(true);
    expect(result.outcomes[0].finalPass).toBe(true);
    expect(result.summary.finalPassRate).toBe(100);
  });

  it("runFrozenEval resumes completed prompts, counts quota-interrupted repairs as API errors, and stops on repeated errors", async () => {
    const snowPatch = getCase("snow-footstep")!.patch;
    const dataset: EvalPromptDataset = {
      version: "test",
      frozenAt: "2026-12-09",
      description: "resume test",
      prompts: [
        { id: "t1", category: "foley", prompt: "qqv test one" },
        { id: "t2", category: "foley", prompt: "qqv test two" },
        { id: "t3", category: "ui", prompt: "qqv test three" },
        { id: "t4", category: "ui", prompt: "qqv test four" },
      ],
    };
    const prior: EvalPromptOutcome = {
      id: "t1", category: "foley", prompt: "qqv test one", ok: true, latencyMs: 1, iteration1Pass: true, finalPass: true,
      repairCount: 0, targetSource: "llm", ruleId: null, iteration1Gates: [], finalGates: [], failedDiagnostics: [],
      trace: [{ iteration: 1, kind: "generate", pass: true, failedGates: [], diagnostics: [], modelId: "gemini-x", latencyMs: 5 }],
      critic: null,
    };
    const json = (status: number, body: object) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const prompts: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as { prompt: string };
      prompts.push(`${url} ${body.prompt}`);
      const quota = { error: "Upstream provider quota or rate limit reached.", code: "RATE_LIMITED" };
      if (url === "/api/repair" || body.prompt !== "qqv test two") return json(429, quota);
      // A design whose declared length (3–5 s) the 0.3 s footstep cannot meet: Gate C fails, a repair is needed.
      return json(200, {
        patch: snowPatch,
        acousticTarget: { durationRangeSec: [3, 5], attackClass: "transient", spectralClass: "broadband", characterClass: "percussive" },
        designNotes: "too short on purpose",
        isFundamentalLimit: false,
        provider: "google",
        modelId: "gemini-y",
        latencyMs: 7,
      });
    }) as unknown as typeof fetch;

    const result = await runFrozenEval({ dataset, gitSha: "abc1234", fetchFn: mockFetch, prior: [prior], maxConsecutiveErrors: 2 });

    // t1 reused without a call; t2 designed, then its repair hit the quota; t3 failed outright; t4 never started.
    expect(prompts.some((p) => p.includes("qqv test one"))).toBe(false);
    expect(prompts.some((p) => p.includes("qqv test four"))).toBe(false);
    expect(result.outcomes.map((o) => o.id)).toEqual(["t1", "t2", "t3"]);
    expect(result.outcomes[1].ok).toBe(true);
    expect(result.outcomes[1].interrupted).toMatch(/Auto-repair 1\/3 stopped/);
    expect(result.outcomes[2].ok).toBe(false);
    expect(result.status).toBe("partial");
    expect(result.summary.completed).toBe(1);
    expect(result.summary.apiErrors).toBe(2);
    expect(result.summary.interrupted).toBe(1);
    expect(result.summary.finalPassRate).toBe(100);
    expect(result.summary.modelsUsed).toEqual({ "gemini-x": 1, "gemini-y": 1 });
  });

  it("§6F offline baseline quantitatively proves vocal sketch beats text-only on Gate D", async () => {
    const res = await runOfflinePresetBaseline();
    expect(res.mode).toBe("preset-offline");
    expect(res.pairs).toHaveLength(2);

    const pew = res.pairs.find((p) => p.id === "pew-laser")!;
    expect(pew.textOnly.gateDPass).toBe(false);
    expect(pew.withVocal.gateDPass).toBe(true);
    expect(pew.deltas.envelopeR).toBeGreaterThan(0.7);
    expect(pew.withVocal.pitchR).toBeGreaterThanOrEqual(0.7);

    const beatbox = res.pairs.find((p) => p.id === "beatbox-rain")!;
    expect(beatbox.textOnly.gateDPass).toBe(false);
    expect(beatbox.withVocal.gateDPass).toBe(true);
    expect(beatbox.deltas.envelopeR).toBeGreaterThan(0.6);

    // Ensure skipped Gate D yields clean null metrics
    expect(extractGateDMetrics(undefined).envelopeR).toBeNull();
  });

  it("§6E listening tally schema, binomial p-value, and protocol deck resolution work cleanly", () => {
    expect(listeningTestRaw.schemaVersion).toBe("1.0");
    const meta = getListeningProtocolMeta();
    expect(meta.total).toBe(10);
    for (const item of BLIND_ID_ITEMS) {
      const resolved = resolveListeningPatch(item.caseId);
      expect(resolved).not.toBeNull();
    }

    // Exact binomial upper-tail p-value: 24/30 correct vs 25% chance is highly significant
    expect(binomialUpperTailP(24, 30, 0.25)).toBeLessThan(0.0001);
    // 1/4 correct at 25% chance is not significant
    expect(binomialUpperTailP(1, 4, 0.25)).toBeGreaterThan(0.5);

    const makeTally = (pid: string, correctN: number): ParticipantTally =>
      ParticipantTallySchema.parse({
        protocolVersion: "1.0-llm-generated",
        participantId: pid,
        completedAt: "2026-12-10T08:00:00.000Z",
        task1: {
          correct: correctN,
          total: 10,
          accuracy: correctN / 10,
          chanceBaseline: 0.25,
          answers: BLIND_ID_ITEMS.map((item, idx) => ({
            id: item.id,
            caseId: item.caseId,
            category: item.category,
            selected: idx < correctN ? item.correctPrompt : item.distractors[0],
            correct: idx < correctN,
          })),
        },
        task2: {
          yes: 2,
          partly: 0,
          no: 1,
          total: 3,
          answers: [
            { id: "r1", caseId: "vocal-pew", sketchId: "pew", rating: "yes" },
            { id: "r2", caseId: "vocal-beatbox-rain", sketchId: "beatbox", rating: "yes" },
            { id: "r3", caseId: "vocal-whisper", sketchId: "whisper", rating: "no" },
          ],
        },
      });

    const agg = aggregateListeningTallies([
      makeTally("p-a", 8),
      makeTally("p-b", 9),
      makeTally("p-c", 7),
    ]);
    expect(agg.status).toBe("collected");
    expect(agg.participantCount).toBe(3);
    expect(agg.task1.correct).toBe(24);
    expect(agg.task1.total).toBe(30);
    expect(agg.task1.accuracyPct).toBe(80);
    expect(agg.task1.binomialPValueVsChance).toBeLessThan(0.0001);
    expect(agg.task2.r1.yes).toBe(3);
    expect(agg.task2.r1.yesOrPartlyPct).toBe(100);
    expect(agg.task2.r3.no).toBe(3);
  });
});
