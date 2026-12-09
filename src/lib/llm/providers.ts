import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

export type ProviderId = "google" | "openai" | "deepseek";
export type ProviderPreference = "auto" | ProviderId;

export interface ResolvedModel {
  provider: ProviderId;
  modelId: string;
  model: LanguageModel;
  viaByok: boolean;
}

export interface ProviderHealth {
  providers: Record<ProviderId, boolean>;
  anyConfigured: boolean;
  audioCriticAvailable: boolean;
  defaultModel: string;
}

/**
 * Gemini models tried in order (measured Dec 9, 2026 with the Architect prompt):
 * - gemini-3.5-flash-lite passed the most Lab cases (4–10 s per call);
 * - gemini-2.5-flash is fast (4–5 s) but passed fewer;
 * - gemini-3.5-flash / 3.8-flash timed out (> 90 s) or returned 503 "high demand",
 *   and gemini-3.5-flash allows only 20 requests/day on the free tier.
 * Free-tier quotas are per model, so a chain of different models also multiplies
 * daily capacity. Override with GEMINI_MODEL and GEMINI_FALLBACK_MODELS (comma list).
 */
export const DEFAULT_GEMINI_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-flash-lite-latest",
];

/** Output budget for patch generation/repair. Thinking tokens count against it on Gemini. */
export const PATCH_MAX_OUTPUT_TOKENS = 12_000;
/** Output budget for each critic stage (small JSON, but thinking models still need headroom). */
export const CRITIC_MAX_OUTPUT_TOKENS = 4_000;

export function getGeminiModelChain(): string[] {
  const primary = process.env.GEMINI_MODEL?.trim();
  const fallbackEnv = process.env.GEMINI_FALLBACK_MODELS;
  const fallbacks =
    fallbackEnv !== undefined
      ? fallbackEnv.split(",").map((m) => m.trim()).filter(Boolean)
      : DEFAULT_GEMINI_CHAIN.slice(primary ? 0 : 1);
  return [...new Set([primary || DEFAULT_GEMINI_CHAIN[0], ...fallbacks])];
}

export function getDefaultModelId(provider: ProviderId): string {
  switch (provider) {
    case "google":
      return getGeminiModelChain()[0];
    case "openai":
      return process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
    case "deepseek":
      return process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash";
  }
}

/** All model IDs to try for a provider, in order (only Gemini has a chain). */
function modelIdsFor(provider: ProviderId): string[] {
  return provider === "google" ? getGeminiModelChain() : [getDefaultModelId(provider)];
}

function expandCandidates(provider: ProviderId, apiKey: string, viaByok: boolean): ResolvedModel[] {
  return modelIdsFor(provider).map((modelId) => ({
    provider,
    modelId,
    model: createModelInstance(provider, apiKey, modelId),
    viaByok,
  }));
}

function getServerKey(provider: ProviderId): string | null {
  switch (provider) {
    case "google":
      return (
        process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
        process.env.GEMINI_API_KEY?.trim() ||
        null
      );
    case "openai":
      return process.env.OPENAI_API_KEY?.trim() || null;
    case "deepseek":
      return process.env.DEEPSEEK_API_KEY?.trim() || null;
  }
}

function createModelInstance(provider: ProviderId, apiKey: string, modelId: string): LanguageModel {
  switch (provider) {
    case "google":
      return createGoogle({ apiKey })(modelId);
    case "openai":
      return createOpenAI({ apiKey })(modelId);
    case "deepseek":
      return createDeepSeek({ apiKey })(modelId);
  }
}

export function getProviderHealth(): ProviderHealth {
  const google = Boolean(getServerKey("google"));
  const openai = Boolean(getServerKey("openai"));
  const deepseek = Boolean(getServerKey("deepseek"));
  return {
    providers: { google, openai, deepseek },
    anyConfigured: google || openai || deepseek,
    audioCriticAvailable: google,
    defaultModel: getDefaultModelId("google"),
  };
}

/**
 * Extract optional BYOK key from request header without ever storing or logging it.
 */
export function extractByokKey(req: Request): string | null {
  const raw = req.headers.get("x-byok-key")?.trim();
  if (!raw || raw.length < 8 || raw.length > 256) return null;
  return raw;
}

/**
 * Build an ordered failover list of provider models.
 * `requireAudio: true` restricts candidates to Gemini (native multimodal WAV input).
 */
export function resolveProviderCandidates(opts: {
  preference?: ProviderPreference;
  byokKey?: string | null;
  requireAudio?: boolean;
}): ResolvedModel[] {
  const pref = opts.preference ?? "auto";
  const byok = opts.byokKey?.trim() || null;
  const requireAudio = Boolean(opts.requireAudio);

  if (byok) {
    if (requireAudio) {
      if (pref !== "auto" && pref !== "google") return [];
      return expandCandidates("google", byok, true);
    }
    if (pref !== "auto") return expandCandidates(pref, byok, true);
    // Auto BYOK inference by common prefix
    const order: ProviderId[] = byok.startsWith("AIza")
      ? ["google"]
      : byok.startsWith("sk-")
        ? ["openai", "deepseek"]
        : ["google", "openai", "deepseek"];
    return order.flatMap((p) => expandCandidates(p, byok, true));
  }

  const baseOrder: ProviderId[] = requireAudio
    ? ["google"]
    : pref === "auto"
      ? ["google", "openai", "deepseek"]
      : [pref, ...(["google", "openai", "deepseek"] as ProviderId[]).filter((p) => p !== pref)];

  const resolved: ResolvedModel[] = [];
  for (const p of baseOrder) {
    const key = getServerKey(p);
    if (!key) continue;
    resolved.push(...expandCandidates(p, key, false));
  }
  return resolved;
}

/**
 * Sanitize upstream errors so API keys, tokens, or prompts are never echoed back to clients or logs.
 */
export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : "Upstream model request failed.";
  const cleaned = raw
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, "[redacted]")
    .replace(/sk-[0-9A-Za-z\-_]{10,}/g, "[redacted]")
    .replace(/Bearer\s+[0-9A-Za-z\-._~+/]+=*/gi, "Bearer [redacted]");
  if (/timeout|aborted/i.test(cleaned)) return "Model request timed out.";
  if (/401|403|api key|unauthenticated|unauthorized/i.test(cleaned)) {
    return "Provider rejected authentication. Check your API key or switch to Zero-Key Preset Mode.";
  }
  if (/high demand|overloaded|503|service unavailable/i.test(cleaned)) {
    return "The model is busy right now (high demand), including the backup models. Try again in a moment, or use Zero-Key Mode.";
  }
  if (/429|quota|rate limit/i.test(cleaned)) {
    return "Upstream provider quota or rate limit reached. Try again shortly, supply a BYOK key, or use Zero-Key Mode.";
  }
  return cleaned.slice(0, 220);
}

export interface FailoverAttempt {
  modelId: string;
  error: string;
  ms: number;
}

export interface FailoverContext {
  /** Aborts when this attempt's time slice (or the caller's signal) runs out. */
  signal: AbortSignal;
  /** Retries the SDK may do on this attempt: 0 except on the last candidate, so a busy model fails over fast. */
  maxRetries: number;
}

export interface FailoverOptions {
  /** Wall-clock budget across all attempts (keep below the route's maxDuration). */
  totalBudgetMs?: number;
  /** Cap for a single attempt. */
  perAttemptMs?: number;
}

const MIN_ATTEMPT_MS = 4_000;

/**
 * Try candidates in order within one time budget. A timeout, 503, unparseable
 * output or any other error moves on to the next model; an authentication error
 * skips the remaining models that share the same key.
 */
export async function runWithFailover<T>(
  candidates: ResolvedModel[],
  fn: (candidate: ResolvedModel, ctx: FailoverContext) => Promise<T>,
  opts: FailoverOptions = {},
): Promise<{
  value: T;
  provider: ProviderId;
  modelId: string;
  latencyMs: number;
  attempts: FailoverAttempt[];
}> {
  const totalBudgetMs = opts.totalBudgetMs ?? 52_000;
  const perAttemptMs = opts.perAttemptMs ?? 30_000;
  const start = Date.now();
  const attempts: FailoverAttempt[] = [];
  const authFailed = new Set<string>();
  let lastError: unknown = new Error("No LLM provider configured.");

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const keyGroup = `${candidate.provider}:${candidate.viaByok ? "byok" : "server"}`;
    if (authFailed.has(keyGroup)) continue;
    const remaining = totalBudgetMs - (Date.now() - start);
    if (remaining < MIN_ATTEMPT_MS) break;
    const isLast = i === candidates.length - 1;
    const t0 = Date.now();
    try {
      const value = await fn(candidate, {
        signal: AbortSignal.timeout(Math.min(perAttemptMs, remaining)),
        maxRetries: isLast ? 1 : 0,
      });
      return {
        value,
        provider: candidate.provider,
        modelId: candidate.modelId,
        latencyMs: Date.now() - t0,
        attempts,
      };
    } catch (err) {
      lastError = err;
      const msg = sanitizeErrorMessage(err);
      attempts.push({ modelId: candidate.modelId, error: msg, ms: Date.now() - t0 });
      if (/authentication/i.test(msg)) authFailed.add(keyGroup);
    }
  }
  throw lastError;
}
