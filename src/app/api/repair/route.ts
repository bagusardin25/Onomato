import { generateText, Output } from "ai";
import { buildRepairUserPrompt, REPAIR_SYSTEM_PROMPT } from "@/lib/llm/prompts";
import {
  extractByokKey,
  PATCH_MAX_OUTPUT_TOKENS,
  resolveProviderCandidates,
  runWithFailover,
  sanitizeErrorMessage,
} from "@/lib/llm/providers";
import {
  getClientIp,
  rateLimitHeaders,
  synthByokLimiter,
  synthServerLimiter,
} from "@/lib/llm/rate-limit";
import { finalizeLlmPatchResponse, LlmPatchResponseSchema, RepairRequestSchema } from "@/lib/llm/schemas";
import { autoFixPatch, ensureVoiceFollow } from "@/lib/schema/autofix";
import { normalizePatch } from "@/lib/schema/patch";
import type { SketchSummary } from "@/lib/vocal/contours";

export const maxDuration = 60;

export async function POST(req: Request) {
  const byokKey = extractByokKey(req);
  const ip = getClientIp(req);
  const limiter = byokKey ? synthByokLimiter : synthServerLimiter;
  const rl = limiter.check(ip);
  const rlHeaders = rateLimitHeaders(rl);

  if (!rl.allowed) {
    return Response.json(
      {
        error: `Rate limit reached. Try again in ${rl.retryAfterSec}s.`,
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

  const parsed = RepairRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid repair request.",
        code: "VALIDATION_ERROR",
      },
      { status: 400, headers: rlHeaders },
    );
  }

  const { prompt, patch, diagnostics, iteration, sketchSummary, provider: preference } = parsed.data;
  const candidates = resolveProviderCandidates({ preference, byokKey, requireAudio: false });
  if (candidates.length === 0) {
    return Response.json(
      {
        error: "No LLM API key is configured for self-repair.",
        code: "NO_API_KEY",
        zeroKeyFallback: true,
      },
      { status: 503, headers: rlHeaders },
    );
  }

  const normalizedSummary: SketchSummary | null = sketchSummary
    ? {
        ...sketchSummary,
        pointsSpanSec: sketchSummary.pointsSpanSec ?? sketchSummary.durationSec,
      }
    : null;

  // Strip embedded sketch arrays from patch before sending to LLM (raw sketch stays in browser)
  const patchWithoutRawSketch = { ...patch, sketch: null };

  try {
    const { value: rawValue, provider, modelId, latencyMs, attempts } = await runWithFailover(
      candidates,
      async (candidate, { signal, maxRetries }) => {
        const res = await generateText({
          model: candidate.model,
          system: REPAIR_SYSTEM_PROMPT,
          prompt: buildRepairUserPrompt(
            prompt,
            patchWithoutRawSketch,
            diagnostics,
            iteration,
            normalizedSummary,
          ),
          output: Output.object({ schema: LlmPatchResponseSchema }),
          maxOutputTokens: PATCH_MAX_OUTPUT_TOKENS,
          maxRetries,
          abortSignal: signal,
        });
        return res.output;
      },
    );
    const value = finalizeLlmPatchResponse(rawValue);

    const norm = normalizePatch(value.patch);
    if (!norm.patch) {
      return Response.json(
        {
          error: `Repaired patch failed normalization: ${norm.errors.join("; ")}`,
          code: "SCHEMA_NORMALIZE_FAILED",
        },
        { status: 502, headers: rlHeaders },
      );
    }

    const fixed = autoFixPatch(norm.patch);
    // With a vocal sketch, guarantee the voice drives timing (see ensureVoiceFollow).
    const voice = normalizedSummary ? ensureVoiceFollow(fixed.patch, normalizedSummary) : null;
    return Response.json(
      {
        patch: voice?.patch ?? fixed.patch,
        autoFixes: [...fixed.fixes, ...(voice?.fixes ?? [])],
        acousticTarget: value.acousticTarget,
        designNotes: value.designNotes,
        isFundamentalLimit: value.isFundamentalLimit,
        limitReason: value.limitReason ?? null,
        clamps: norm.clamps,
        iteration,
        provider,
        modelId,
        latencyMs,
        fallbacks: attempts.map((a) => `${a.modelId}: ${a.error}`),
      },
      { headers: rlHeaders },
    );
  } catch (err) {
    const msg = sanitizeErrorMessage(err);
    const status = /timed out/i.test(msg) ? 504 : /rate limit|quota/i.test(msg) ? 429 : 502;
    return Response.json(
      { error: msg, code: "REPAIR_FAILED" },
      { status, headers: rlHeaders },
    );
  }
}
