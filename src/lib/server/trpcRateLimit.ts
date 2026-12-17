import type { NextApiResponse } from "next";

/**
 * Window of the per-IP, per-procedure limiter every tRPC procedure runs
 * (`rateLimitMiddleware` in `server/api/trpc.ts`). Shared so the v1 handlers
 * that call routers in-process can tell a throttled caller when to retry.
 */
export const TRPC_RATE_LIMIT_WINDOW_MS = 60 * 1000;

/**
 * Answer a TOO_MANY_REQUESTS thrown by that limiter the way the v1 route
 * guards (`applyRateLimit`) answer their own: 429, `Retry-After`, and
 * `retryAfterSeconds` in the body. The limiter does not expose its reset
 * time, so the full window is the honest upper bound.
 */
export function sendTrpcRateLimited(res: NextApiResponse) {
  const retryAfterSeconds = Math.ceil(TRPC_RATE_LIMIT_WINDOW_MS / 1000);
  res.setHeader("Retry-After", String(retryAfterSeconds));
  return res.status(429).json({
    error: "Too many requests",
    code: "TOO_MANY_REQUESTS",
    retryAfterSeconds,
  });
}
