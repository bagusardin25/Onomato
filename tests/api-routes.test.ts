import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64, encodeWav } from "@/lib/dsp/wav";
import {
  DEFAULT_GEMINI_CHAIN,
  getGeminiModelChain,
  PATCH_MAX_OUTPUT_TOKENS,
  resolveProviderCandidates,
  sanitizeErrorMessage,
} from "@/lib/llm/providers";
import {
  createRateLimiter,
  criticByokLimiter,
  criticServerLimiter,
  synthByokLimiter,
  synthServerLimiter,
} from "@/lib/llm/rate-limit";
import { MAX_CRITIC_WAV_BYTES } from "@/lib/llm/schemas";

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

const SAMPLE_LLM_PATCH_RESPONSE = {
  patch: {
    name: "Test Laser",
    durationSec: 1.2,
    nodes: [
      {
        id: "fm1",
        type: "fm_operator" as const,
        carrierFreq: 2800,
        carrierEndFreq: 800,
        modRatio: 1.5,
        modIndex: 2.5,
        modDecaySec: 0.2,
        startSec: 0,
        durationSec: 0.4,
        level: 0.35,
      },
      {
        id: "env1",
        type: "gain_envelope" as const,
        attackSec: 0.002,
        holdSec: 0.02,
        decaySec: 0.3,
        sustainLevel: 0.001,
        releaseSec: 0.05,
        peakGain: 1,
      },
    ],
    connections: [
      { from: "fm1", to: "env1" },
      { from: "env1", to: "master" },
    ],
    macros: [
      {
        id: "pitch",
        label: "Pitch",
        value: 0.5,
        targets: [{ nodeId: "fm1", param: "carrierFreq", min: 1400, max: 5600, curve: "exp" as const }],
      },
    ],
    bindings: [],
  },
  acousticTarget: {
    durationRangeSec: [0.1, 2] as [number, number],
    attackClass: "transient" as const,
    spectralClass: "bright" as const,
    characterClass: "tonal" as const,
  },
  designNotes: "FM laser sweep with fast decay.",
  isFundamentalLimit: false,
};

function makeValidWavBase64(durSec = 0.2, sr = 16000): string {
  const ch = new Float32Array(Math.round(durSec * sr));
  for (let i = 0; i < ch.length; i++) ch[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.4;
  return bytesToBase64(encodeWav([ch], sr));
}

describe("Stage 2 backend: rate limiting, providers, schemas & API routes", () => {
  beforeEach(() => {
    mockGenerateText.mockReset();
    synthServerLimiter.reset();
    synthByokLimiter.reset();
    criticServerLimiter.reset();
    criticByokLimiter.reset();
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODELS;
  });

  it("enforces sliding-window rate limits and recovers after window expiry", () => {
    const limiter = createRateLimiter({ windowMs: 10_000, maxRequests: 2 });
    expect(limiter.check("1.2.3.4", 1000).allowed).toBe(true);
    expect(limiter.check("1.2.3.4", 2000).allowed).toBe(true);
    const blocked = limiter.check("1.2.3.4", 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(8);
    expect(limiter.check("1.2.3.4", 12_000).allowed).toBe(true);
  });

  it("redacts API keys and tokens from sanitized error messages", () => {
    const err = new Error("Auth failed for key AIzaSyAbCdEfGhIjKlMnOpQrStUv and sk-secret1234567890");
    const safe = sanitizeErrorMessage(err);
    expect(safe).not.toContain("AIza");
    expect(safe).not.toContain("sk-secret");
  });

  it("resolves BYOK & audio-capable providers properly", () => {
    const googleAuto = resolveProviderCandidates({ preference: "auto", byokKey: "AIzaFakeKeyForTest12345" });
    expect(new Set(googleAuto.map((c) => c.provider))).toEqual(new Set(["google"]));
    expect(googleAuto.map((c) => c.modelId)).toEqual(DEFAULT_GEMINI_CHAIN);

    const audioForOpenAi = resolveProviderCandidates({
      preference: "openai",
      byokKey: "sk-fakekey123456789",
      requireAudio: true,
    });
    expect(audioForOpenAi).toEqual([]);
  });

  it("builds the Gemini model chain from env overrides without duplicates", () => {
    expect(getGeminiModelChain()).toEqual(DEFAULT_GEMINI_CHAIN);
    process.env.GEMINI_MODEL = "gemini-x";
    expect(getGeminiModelChain()).toEqual(["gemini-x", ...DEFAULT_GEMINI_CHAIN]);
    process.env.GEMINI_FALLBACK_MODELS = "gemini-y, gemini-x ,";
    expect(getGeminiModelChain()).toEqual(["gemini-x", "gemini-y"]);
    process.env.GEMINI_FALLBACK_MODELS = "";
    expect(getGeminiModelChain()).toEqual(["gemini-x"]);
  });

  it("POST /api/generate fails over to the next Gemini model when one is busy, fast", async () => {
    process.env.GEMINI_API_KEY = "AIzaServerKeyForUnitTests123";
    mockGenerateText
      .mockRejectedValueOnce(new Error("This model is currently experiencing high demand (503)"))
      .mockResolvedValueOnce({ output: SAMPLE_LLM_PATCH_RESPONSE });
    const res = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Laser ricochet" }),
      }),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      modelId: string;
      fallbacks: string[];
      acousticTarget: { durationRangeSec: number[] };
      autoFixes: string[];
    };
    expect(data.modelId).toBe(DEFAULT_GEMINI_CHAIN[1]);
    expect(data.fallbacks).toHaveLength(1);
    expect(data.fallbacks[0]).toContain(DEFAULT_GEMINI_CHAIN[0]);
    expect(data.acousticTarget.durationRangeSec).toEqual([0.1, 2]);
    expect(data.autoFixes).toEqual([]);

    const firstCall = mockGenerateText.mock.calls[0][0] as { maxOutputTokens: number; maxRetries: number; abortSignal: AbortSignal };
    expect(firstCall.maxOutputTokens).toBe(PATCH_MAX_OUTPUT_TOKENS);
    expect(firstCall.maxOutputTokens).toBeGreaterThanOrEqual(8000);
    expect(firstCall.maxRetries).toBe(0);
    expect(firstCall.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("POST /api/generate sends retrieved reference recipes to the model (and can be switched off)", async () => {
    process.env.GEMINI_API_KEY = "AIzaServerKeyForUnitTests123";
    mockGenerateText.mockResolvedValue({ output: SAMPLE_LLM_PATCH_RESPONSE });
    const call = async (body: object) => {
      const res = await generatePOST(
        new Request("http://localhost/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { recipes: { id: string }[] };
    };
    const on = await call({ prompt: "Bubbles popping in a fish tank" });
    expect(on.recipes.map((r) => r.id)).toContain("sfx-bubble");
    const sentOn = (mockGenerateText.mock.calls[0][0] as { prompt: string }).prompt;
    expect(sentOn).toContain("Reference recipes");
    expect(sentOn).toContain('"Cartoon bubbles popping"');

    const off = await call({ prompt: "Bubbles popping in a fish tank", useRecipes: false });
    expect(off.recipes).toEqual([]);
    expect((mockGenerateText.mock.calls[1][0] as { prompt: string }).prompt).not.toContain("Reference recipes");
    mockGenerateText.mockReset();
  });

  it("POST /api/generate auto-fixes structural slips and reports them", async () => {
    process.env.GEMINI_API_KEY = "AIzaServerKeyForUnitTests123";
    const sloppy = structuredClone(SAMPLE_LLM_PATCH_RESPONSE);
    sloppy.patch.macros[0].targets[0].param = "fm1.frequency";
    mockGenerateText.mockResolvedValueOnce({ output: sloppy });
    const res = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Laser ricochet" }),
      }),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { patch: { macros: { targets: { param: string }[] }[] }; autoFixes: string[] };
    expect(data.patch.macros[0].targets[0].param).toBe("carrierFreq");
    expect(data.autoFixes).toHaveLength(1);
  });

  it("POST /api/generate handles invalid JSON, validation errors, missing key, and valid BYOK generation", async () => {
    const badJson = await generatePOST(
      new Request("http://localhost/api/generate", { method: "POST", body: "{not json" }),
    );
    expect(badJson.status).toBe(400);

    const empty = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "   " }),
      }),
    );
    expect(empty.status).toBe(400);

    const noKey = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Laser ricochet" }),
      }),
    );
    expect(noKey.status).toBe(503);
    const noKeyJson = (await noKey.json()) as { code: string; zeroKeyFallback: boolean };
    expect(noKeyJson.code).toBe("NO_API_KEY");
    expect(noKeyJson.zeroKeyFallback).toBe(true);

    // Valid voice-only request with BYOK key and mocked LLM
    mockGenerateText.mockResolvedValueOnce({ output: SAMPLE_LLM_PATCH_RESPONSE });
    const ok = await generatePOST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-byok-key": "AIzaTestByokKeyForUnitTests",
        },
        body: JSON.stringify({
          prompt: "",
          sketchSummary: {
            durationSec: 1.5,
            voicedRatio: 0.6,
            medianPitchHz: 320,
            onsetsSec: [0.06, 0.68, 1.06],
            envelopeDb: [-10, -2, -40],
            pitchCentsRelative: [200, 0, -200],
            centroidHz: [1200, 900, 700],
          },
        }),
      }),
    );
    expect(ok.status).toBe(200);
    const okData = (await ok.json()) as { patch: { version: number; name: string }; provider: string };
    expect(okData.patch.version).toBe(1);
    expect(okData.patch.name).toBe("Test Laser");
    expect(okData.provider).toBe("google");
  });

  it("POST /api/repair enforces max 3 iterations server-side and returns normalized repaired patch", async () => {
    const tooMany = await repairPOST(
      new Request("http://localhost/api/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-byok-key": "AIzaTestByokKeyForUnitTests" },
        body: JSON.stringify({
          prompt: "Laser ricochet",
          patch: SAMPLE_LLM_PATCH_RESPONSE.patch,
          diagnostics: ["Gate B FAIL: silent"],
          iteration: 4,
        }),
      }),
    );
    expect(tooMany.status).toBe(400);

    mockGenerateText.mockResolvedValueOnce({ output: SAMPLE_LLM_PATCH_RESPONSE });
    const repaired = await repairPOST(
      new Request("http://localhost/api/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-byok-key": "AIzaTestByokKeyForUnitTests" },
        body: JSON.stringify({
          prompt: "Laser ricochet",
          patch: SAMPLE_LLM_PATCH_RESPONSE.patch,
          diagnostics: ["Gate B FAIL: clipping"],
          iteration: 2,
        }),
      }),
    );
    expect(repaired.status).toBe(200);
    const repData = (await repaired.json()) as { iteration: number; patch: { version: number } };
    expect(repData.iteration).toBe(2);
    expect(repData.patch.version).toBe(1);
  });

  it("POST /api/critic enforces WAV validation, runs a true blind Stage 1 pass (no prompt), and degrades gracefully", async () => {
    // Non-WAV bytes rejected
    const badWav = await criticPOST(
      new Request("http://localhost/api/critic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Laser",
          wavBase64: Buffer.from("NOT_A_WAV_FILE_PADDING_PADDING_PADDING_PADDING_PADDING").toString("base64"),
        }),
      }),
    );
    expect(badWav.status).toBe(400);

    // Oversized WAV (> 256 KB) rejected
    const bigBuf = Buffer.alloc(MAX_CRITIC_WAV_BYTES + 2048);
    bigBuf.write("RIFF", 0);
    bigBuf.write("WAVE", 8);
    const tooBig = await criticPOST(
      new Request("http://localhost/api/critic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Laser", wavBase64: bigBuf.toString("base64") }),
      }),
    );
    expect([400, 413]).toContain(tooBig.status);

    // Unavailable Gemini key returns graceful 200 status="unavailable"
    const wavB64 = makeValidWavBase64(0.2);
    const noKey = await criticPOST(
      new Request("http://localhost/api/critic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Laser ricochet", wavBase64: wavB64 }),
      }),
    );
    expect(noKey.status).toBe(200);
    expect(((await noKey.json()) as { status: string }).status).toBe("unavailable");

    // True 2-stage blind critic: Stage 1 MUST NOT receive the user's secret prompt!
    mockGenerateText
      .mockResolvedValueOnce({
        output: { soundsLike: "A descending sci-fi laser zap", characterTags: ["tonal", "bright"], confidence: 0.9 },
      })
      .mockResolvedValueOnce({
        output: {
          score: 8,
          blindMatch: true,
          gapDiagnosis: "Matches laser ricochet well.",
          dspFixes: [],
          isFundamentalLimit: false,
        },
      });

    const ok = await criticPOST(
      new Request("http://localhost/api/critic", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-byok-key": "AIzaTestByokKeyForUnitTests",
        },
        body: JSON.stringify({ prompt: "SECRET_UNIQUE_LASER_PROMPT", wavBase64: wavB64 }),
      }),
    );
    expect(ok.status).toBe(200);
    const res = (await ok.json()) as { status: string; score: number; blindMatch: boolean };
    expect(res.status).toBe("ok");
    expect(res.score).toBe(8);
    expect(res.blindMatch).toBe(true);

    // Prove Stage 1 was strictly blind (prompt never leaked into call #1)
    expect(mockGenerateText).toHaveBeenCalledTimes(2);
    const call1Serialized = JSON.stringify(mockGenerateText.mock.calls[0][0]);
    const call2Serialized = JSON.stringify(mockGenerateText.mock.calls[1][0]);
    expect(call1Serialized).not.toContain("SECRET_UNIQUE_LASER_PROMPT");
    expect(call2Serialized).toContain("SECRET_UNIQUE_LASER_PROMPT");
    expect(call2Serialized).toContain("descending sci-fi laser zap");
  });
});
