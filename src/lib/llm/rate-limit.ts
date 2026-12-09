export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSec: number;
}

/**
 * Sliding-window in-memory IP rate limiter.
 * Note (documented in PLAN §9.2): in-memory per serverless instance on Vercel (best-effort)
 * layered on top of upstream provider quotas.
 */
export function createRateLimiter(config: RateLimitConfig) {
  const hits = new Map<string, number[]>();
  const maxEntries = config.maxEntries ?? 2000;

  return {
    check(key: string, now = Date.now()): RateLimitDecision {
      const cutoff = now - config.windowMs;
      const existing = hits.get(key) ?? [];
      const recent = existing.filter((t) => t > cutoff);

      if (recent.length >= config.maxRequests) {
        const oldest = recent[0] ?? now;
        const resetAtMs = oldest + config.windowMs;
        hits.set(key, recent);
        return {
          allowed: false,
          limit: config.maxRequests,
          remaining: 0,
          resetAtMs,
          retryAfterSec: Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
        };
      }

      recent.push(now);
      if (hits.size >= maxEntries && !hits.has(key)) {
        const firstKey = hits.keys().next().value;
        if (firstKey !== undefined) hits.delete(firstKey);
      }
      hits.set(key, recent);

      const oldest = recent[0] ?? now;
      return {
        allowed: true,
        limit: config.maxRequests,
        remaining: Math.max(0, config.maxRequests - recent.length),
        resetAtMs: oldest + config.windowMs,
        retryAfterSec: 0,
      };
    },
    reset() {
      hits.clear();
    },
  };
}

export function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "local";
}

export function rateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
  };
  if (!decision.allowed) {
    headers["Retry-After"] = String(decision.retryAfterSec);
  }
  return headers;
}

// Shared per-instance limiters for AI routes (10-minute sliding windows)
export const synthServerLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 25,
});

export const synthByokLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 60,
});

export const criticServerLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 12,
});

export const criticByokLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 30,
});
