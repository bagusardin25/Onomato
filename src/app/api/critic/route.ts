import { generateText, Output } from "ai";
import {
  BLIND_LISTENER_SYSTEM_PROMPT,
  CRITIC_DIAGNOSIS_SYSTEM_PROMPT,
} from "@/lib/llm/prompts";
import {
  CRITIC_MAX_OUTPUT_TOKENS,
  extractByokKey,
  resolveProviderCandidates,
  runWithFailover,
  sanitizeErrorMessage,
} from "@/lib/llm/providers";
import {
  criticByokLimiter,
  criticServerLimiter,
  getClientIp,
  rateLimitHeaders,
} from "@/lib/llm/rate-limit";
import {
  BlindListenSchema,
  CriticDiagnosisSchema,
  CriticRequestSchema,
  MAX_CRITIC_WAV_BYTES,
} from "@/lib/llm/schemas";

export const maxDuration = 60;

function decodeAndValidateWav(base64: string): Uint8Array | { error: string; status: number } {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(base64, "base64");
  } catch {
    return { error: "Invalid base64 WAV payload.", status: 400 };
  }
  if (bytes.byteLength > MAX_CRITIC_WAV_BYTES) {
    return {
      error: `WAV payload exceeds ${Math.round(MAX_CRITIC_WAV_BYTES / 1024)} KB limit.`,
      status: 413,
    };
  }
  if (bytes.byteLength < 44) {
    return { error: "WAV payload is too short to be valid PCM audio.", status: 400 };
  }
  const riff = bytes.subarray(0, 4).toString("ascii");
  const wave = bytes.subarray(8, 12).toString("ascii");
  if (riff !== "RIFF" || wave !== "WAVE") {
    return { error: "Audio payload must be a valid RIFF/WAVE file.", status: 400 };
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Two-stage blind multimodal Audio Critic (Gemini audio input):
 * Stage 1 (blind): Gemini hears ONLY the rendered WAV (never sees the prompt).
 * Stage 2 (diagnosis): Gemini compares prompt + Stage 1 blind description + WAV.
 * Timeouts or unavailable keys degrade gracefully so the Gates A–D verified patch is kept.
 */
export async function POST(req: Request) {
  const byokKey = extractByokKey(req);
  const ip = getClientIp(req);
  const limiter = byokKey ? criticByokLimiter : criticServerLimiter;
  const rl = limiter.check(ip);
  const rlHeaders = rateLimitHeaders(rl);

  if (!rl.allowed) {
    return Response.json(
      {
        error: `Audio Critic rate limit reached. Try again in ${rl.retryAfterSec}s.`,
        code: "RATE_LIMITED",
        retryAfterSec: rl.retryAfterSec,
      },
      { status: 429, headers: rlHeaders },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { error: "Request body must be valid JSON.", code: "INVALID_JSON" },
      { status: 400, headers: rlHeaders },
    );
  }

  const parsed = CriticRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid critic request.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: rlHeaders },
    );
  }

  const decoded = decodeAndValidateWav(parsed.data.wavBase64);
  if ("error" in decoded) {
    return Response.json(
      { error: decoded.error, code: "INVALID_WAV" },
      { status: decoded.status, headers: rlHeaders },
    );
  }

  const candidates = resolveProviderCandidates({
    preference: parsed.data.provider,
    byokKey,
    requireAudio: true,
  });

  if (candidates.length === 0) {
    return Response.json(
      {
        status: "unavailable",
        message:
          "Audio Critic requires a Gemini API key (multimodal audio input). Your Gates A–D verified patch is kept.",
      },
      { status: 200, headers: rlHeaders },
    );
  }

  const audioPart = {
    type: "file" as const,
    data: decoded,
    mediaType: "audio/wav",
  };

  const t0 = Date.now();
  let blind: { soundsLike: string; characterTags: string[]; confidence: number } | null = null;

  try {
    // Stage 1: Blind pass — strictly NO prompt included
    const stage1 = await runWithFailover(
      candidates,
      async (candidate, { signal, maxRetries }) => {
        const res = await generateText({
          model: candidate.model,
          system: BLIND_LISTENER_SYSTEM_PROMPT,
          messages: [
            {
              role: "user",
              content: [
                audioPart,
                {
                  type: "text",
                  text: "Listen to this synthesized sound effect and describe what it actually sounds like without guessing any hidden prompt.",
                },
              ],
            },
          ],
          output: Output.object({ schema: BlindListenSchema }),
          maxOutputTokens: CRITIC_MAX_OUTPUT_TOKENS,
          maxRetries,
          abortSignal: signal,
        });
        return res.output;
      },
      { totalBudgetMs: 26_000, perAttemptMs: 15_000 },
    );
    blind = stage1.value;
    const blindDesc = blind;

    // Stage 2: Diagnosis pass — receives prompt + blind description + audio.
    // Prefer the model that did the blind pass, then the rest of the chain.
    const stage2Candidates = [
      ...candidates.filter((c) => c.modelId === stage1.modelId),
      ...candidates.filter((c) => c.modelId !== stage1.modelId),
    ];
    const stage2 = await runWithFailover(
      stage2Candidates,
      async (candidate, { signal, maxRetries }) => {
        const res = await generateText({
          model: candidate.model,
          system: CRITIC_DIAGNOSIS_SYSTEM_PROMPT,
          messages: [
            {
              role: "user",
              content: [
                audioPart,
                {
                  type: "text",
                  text: [
                    `Intended Prompt: "${parsed.data.prompt.trim()}"`,
                    `Stage 1 Blind Listener Description (heard audio only, no prompt): "${blindDesc.soundsLike}"`,
                    `Stage 1 Character Tags: ${blindDesc.characterTags.join(", ")}`,
                    "Evaluate how well the audio matches the intended prompt and propose concrete DSP fixes if score < 7.",
                  ].join("\n"),
                },
              ],
            },
          ],
          output: Output.object({ schema: CriticDiagnosisSchema }),
          maxOutputTokens: CRITIC_MAX_OUTPUT_TOKENS,
          maxRetries,
          abortSignal: signal,
        });
        return res.output;
      },
      { totalBudgetMs: Math.max(8_000, 54_000 - (Date.now() - t0)), perAttemptMs: 18_000 },
    );

    const diag = stage2.value;
    return Response.json(
      {
        status: "ok",
        blindSoundsLike: blind.soundsLike,
        blindTags: blind.characterTags,
        blindConfidence: blind.confidence,
        score: diag.score,
        blindMatch: diag.blindMatch,
        gapDiagnosis: diag.gapDiagnosis,
        dspFixes: diag.dspFixes,
        isFundamentalLimit: diag.isFundamentalLimit,
        provider: stage2.provider,
        modelId: stage2.modelId,
        latencyMs: Date.now() - t0,
      },
      { headers: rlHeaders },
    );
  } catch (err) {
    const msg = sanitizeErrorMessage(err);
    const isTimeout = /timed out/i.test(msg);
    return Response.json(
      {
        status: isTimeout ? "timeout" : "unavailable",
        blindSoundsLike: blind?.soundsLike,
        blindTags: blind?.characterTags,
        message: `${msg} Gates A–D verified patch kept.`,
        latencyMs: Date.now() - t0,
      },
      { status: 200, headers: rlHeaders },
    );
  }
}
