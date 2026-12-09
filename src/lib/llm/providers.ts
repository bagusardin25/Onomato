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

export function getDefaultModelId(provider: ProviderId): string {
  switch (provider) {
    case "google":
      return process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash";
    case "openai":
      return process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
    case "deepseek":
      return process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash";
  }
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
      const modelId = getDefaultModelId("google");
      return [{ provider: "google", modelId, model: createModelInstance("google", byok, modelId), viaByok: true }];
    }
    if (pref !== "auto") {
      const modelId = getDefaultModelId(pref);
      return [{ provider: pref, modelId, model: createModelInstance(pref, byok, modelId), viaByok: true }];
    }
    // Auto BYOK inference by common prefix
    const order: ProviderId[] = byok.startsWith("AIza")
      ? ["google"]
      : byok.startsWith("sk-")
        ? ["openai", "deepseek"]
        : ["google", "openai", "deepseek"];
    return order.map((p) => {
      const modelId = getDefaultModelId(p);
      return { provider: p, modelId, model: createModelInstance(p, byok, modelId), viaByok: true };
    });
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
    const modelId = getDefaultModelId(p);
    resolved.push({ provider: p, modelId, model: createModelInstance(p, key, modelId), viaByok: false });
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
  if (/429|quota|rate limit/i.test(cleaned)) {
    return "Upstream provider quota or rate limit reached. Try again shortly, supply a BYOK key, or use Zero-Key Mode.";
  }
  return cleaned.slice(0, 220);
}

export async function runWithFailover<T>(
  candidates: ResolvedModel[],
  fn: (candidate: ResolvedModel) => Promise<T>,
): Promise<{ value: T; provider: ProviderId; modelId: string; latencyMs: number }> {
  let lastError: unknown = new Error("No LLM provider configured.");
  for (const candidate of candidates) {
    const t0 = Date.now();
    try {
      const value = await fn(candidate);
      return {
        value,
        provider: candidate.provider,
        modelId: candidate.modelId,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
