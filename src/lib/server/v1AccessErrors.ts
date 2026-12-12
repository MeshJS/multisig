import { BotAccessError } from "@/lib/auth/botAccess";

/**
 * HTTP mapping for the errors the v1 wallet/proxy access helpers throw
 * (`authorizeWalletSignerForV1Tx`, `authorizeProxyReadForV1`,
 * `loadActiveProxyForWallet`, and — on the transaction and ballot routes —
 * `assertBotWalletAccess` and the tRPC `assertWalletAccess`, whose
 * TRPCError NOT_FOUND / FORBIDDEN codes are the same denials). Its
 * UNAUTHORIZED (no session address) is deliberately not mapped: the v1 routes
 * always pass the token's address as `sessionWallets`, so it cannot occur
 * there, and a caller that could hit it should answer 401 itself.
 *
 * WHY this exists: the proxy and bot-certificate handlers used to answer every
 * thrown error from those helpers with 403 (or 404 for the proxy lookup) and
 * the error's own message. That was right for the access denials the helpers
 * throw on purpose, but a Prisma failure — database unreachable, pool
 * exhausted — took the same path: the caller was told "not authorized" or
 * "proxy not found" for what was an outage, and got Prisma's message, which
 * names the query and the database host. A bot retrying on 5xx gave up on a
 * transient fault instead, and a bot told its own wallet is missing (a
 * BotAccessError with status 404) heard 403. Only errors the helpers throw on
 * purpose (a known `code`, or a BotAccessError) are now client errors with
 * their message; anything else is logged and answered with a generic 500.
 */

export type V1ErrorResponse = { status: number; body: { error: string } };

/** Codes the access helpers set on denials they throw deliberately. */
const DENIAL_CODES = new Set([
  "ADDRESS_MISMATCH",
  "NOT_SIGNER",
  "BOT_NOT_FOUND",
  "INSUFFICIENT_SCOPE",
  "FORBIDDEN",
]);

const INTERNAL_ERROR: V1ErrorResponse = {
  status: 500,
  body: { error: "Internal server error" },
};

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function messageOr(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * True for the access denials the helpers throw on purpose — the errors
 * `walletAccessErrorResponse` answers with a 4xx. Handlers whose catch-all
 * already logs and answers 500 use this to map only the denials and let
 * everything else (an outage, a bug) keep its existing 500 path.
 */
export function isWalletAccessDenial(error: unknown): boolean {
  if (error instanceof BotAccessError) return true;
  const code = errorCode(error);
  return code === "NOT_FOUND" || (code !== undefined && DENIAL_CODES.has(code));
}

/**
 * Response for an error thrown while authorizing the caller for a wallet.
 * `context` names the route in the server log for unexpected errors.
 */
export function walletAccessErrorResponse(
  error: unknown,
  context: string,
): V1ErrorResponse {
  if (error instanceof BotAccessError) {
    // Convention: 404 = unknown wallet, 403 = known but not permitted.
    return { status: error.status, body: { error: error.message } };
  }
  const code = errorCode(error);
  if (code === "NOT_FOUND") {
    return { status: 404, body: { error: "Wallet not found" } };
  }
  if (code && DENIAL_CODES.has(code)) {
    return {
      status: 403,
      body: { error: messageOr(error, "Not authorized for this wallet") },
    };
  }
  console.error(`[${context}] wallet authorization failed unexpectedly:`, error);
  return INTERNAL_ERROR;
}

/** Response for an error thrown by `loadActiveProxyForWallet`. */
export function proxyLookupErrorResponse(
  error: unknown,
  context: string,
): V1ErrorResponse {
  if (errorCode(error) === "NOT_FOUND") {
    return {
      status: 404,
      body: { error: messageOr(error, "Active proxy not found for this wallet") },
    };
  }
  console.error(`[${context}] proxy lookup failed unexpectedly:`, error);
  return INTERNAL_ERROR;
}
