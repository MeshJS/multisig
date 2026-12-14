/**
 * YOU PROBABLY DON'T NEED TO EDIT THIS FILE, UNLESS:
 * 1. You want to modify request context (see Part 1).
 * 2. You want to create a new middleware or type of procedure (see Part 3).
 *
 * TL;DR - This is where all the tRPC server stuff is created and plugged in. The pieces you will
 * need to use are documented accordingly near the end.
 */

import { initTRPC, TRPCError } from "@trpc/server";
import { type CreateNextContextOptions } from "@trpc/server/adapters/next";
import { type Session } from "next-auth";
import superjson from "superjson";
import { ZodError } from "zod";

import { getServerAuthSession } from "@/server/auth";
import { db } from "@/server/db";
import { getClientIP } from "@/lib/security/rateLimit";
import {
  getWalletSessionFromReq,
  type WalletSessionPayload,
} from "@/lib/auth/walletSession";

function isWalletAddressLike(value: string | null | undefined): value is string {
  if (!value) return false;
  // Bech32 payment/reward addresses
  if (
    value.startsWith("addr1") ||
    value.startsWith("addr_test1") ||
    value.startsWith("stake1") ||
    value.startsWith("stake_test1")
  ) {
    return true;
  }
  // CIP-30 often uses hex-encoded bytes for addresses
  if (/^[0-9a-f]+$/i.test(value) && value.length >= 40) {
    return true;
  }
  return false;
}

/**
 * 1. CONTEXT
 *
 * This section defines the "contexts" that are available in the backend API.
 *
 * These allow you to access things when processing a request, like the database, the session, etc.
 */

interface CreateContextOptions {
  session: Session | null;
  ip: string;
  sessionAddress: string | null;
  sessionWallets: string[];
  primaryWallet: string | null;
}

/**
 * This helper generates the "internals" for a tRPC context. If you need to use it, you can export
 * it from here.
 *
 * Examples of things you may need it for:
 * - testing, so we don't have to mock Next.js' req/res
 * - tRPC's `createSSGHelpers`, where we don't have req/res
 *
 * @see https://create.t3.gg/en/usage/trpc#-serverapitrpcts
 */
const createInnerTRPCContext = (opts: CreateContextOptions) => ({
  session: opts.session,
  sessionAddress: opts.sessionAddress,
  sessionWallets: opts.sessionWallets,
  primaryWallet: opts.primaryWallet,
  ip: opts.ip,
  db,
});

/**
 * Inferred shape of the context every tRPC procedure receives. Used as the
 * type of `ctx` in helper functions that previously had to use `any`.
 */
export type TRPCContext = ReturnType<typeof createInnerTRPCContext>;

/**
 * Structural ctx shape accepted by router helpers. `protectedProcedure`'s
 * middleware narrows `session.expires` to optional, which is not assignable
 * to the base TRPCContext. Helpers consuming ctx use this looser shape so
 * they accept both base and narrowed contexts.
 */
export type AuthCtx = {
  db: TRPCContext["db"];
  ip: string;
  sessionAddress: string | null;
  sessionWallets: string[];
  primaryWallet: string | null;
  session:
    | (Omit<Session, "expires"> & { expires?: string })
    | Session
    | null;
};

/**
 * This is the actual context you will use in your router. It will be used to process every request
 * that goes through your tRPC endpoint.
 *
 * @see https://trpc.io/docs/context
 */
export const createTRPCContext = async (opts: CreateNextContextOptions) => {
  const { req, res } = opts;

  // Get the session from the server using the getServerSession wrapper function
  // Gracefully degrade to anonymous if auth providers are not configured
  let session: Session | null = null;
  try {
    session = await getServerAuthSession({ req, res });
  } catch (err) {
    console.warn("[trpc] getServerAuthSession failed; continuing without session", err);
  }

  // Derive wallet-session information from HttpOnly cookie
  let walletSession: WalletSessionPayload | null = null;
  try {
    walletSession = getWalletSessionFromReq(req);
  } catch (err) {
    console.warn("[trpc] getWalletSessionFromReq failed; continuing without wallet session", err);
  }

  const sessionWallets = walletSession?.wallets ?? [];
  const primaryWallet = walletSession?.primaryWallet ?? (sessionWallets[0] ?? null);

  // Prefer NextAuth user id as sessionAddress when available, otherwise fall back to wallet-session
  const sessionUserId = session?.user?.id ?? null;
  const sessionAddress = isWalletAddressLike(sessionUserId)
    ? sessionUserId
    : (primaryWallet ?? null);
  const ip = getClientIP(req);

  return createInnerTRPCContext({
    session,
    sessionAddress,
    sessionWallets,
    primaryWallet,
    ip,
  });
};

/**
 * 2. INITIALIZATION
 *
 * This is where the tRPC API is initialized, connecting the context and transformer. We also parse
 * ZodErrors so that you get typesafety on the frontend if your procedure fails due to validation
 * errors on the backend.
 */

const t = initTRPC.context<typeof createTRPCContext>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        zodError:
          error.cause instanceof ZodError ? error.cause.flatten() : null,
      },
    };
  },
});

/**
 * Create a server-side caller.
 *
 * @see https://trpc.io/docs/server/server-side-calls
 */
export const createCallerFactory = t.createCallerFactory;

/**
 * 3. ROUTER & PROCEDURE (THE IMPORTANT BIT)
 *
 * These are the pieces you use to build your tRPC API. You should import these a lot in the
 * "/src/server/api/routers" directory.
 */

/**
 * This is how you create new routers and sub-routers in your tRPC API.
 *
 * @see https://trpc.io/docs/router
 */
export const createTRPCRouter = t.router;

/**
 * Middleware for timing procedure execution and adding an artificial delay in development.
 *
 * You can remove this if you don't like it, but it can help catch unwanted waterfalls by simulating
 * network latency that would occur in production but not in local development.
 */
const timingMiddleware = t.middleware(async ({ next, path }) => {
  const start = Date.now();

  if (t._config.isDev) {
    // artificial delay in dev
    const waitMs = Math.floor(Math.random() * 400) + 100;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  const result = await next();

  const end = Date.now();
  // console.log(`[TRPC] ${path} took ${end - start}ms to execute`);

  return result;
});

/**
 * Basic rate limiting middleware keyed by client IP and procedure path.
 * In production, swap the in-memory store with a distributed cache.
 */
import { checkRateLimit } from "@/lib/security/rateLimit";
import { TRPC_RATE_LIMIT_WINDOW_MS } from "@/lib/server/trpcRateLimit";

const rateLimitMiddleware = t.middleware(({ ctx, path, next }) => {
  const ip = ctx.ip ?? "unknown";
  const key = `${ip}:${path}`;
  const windowMs = TRPC_RATE_LIMIT_WINDOW_MS;
  const max = t._config.isDev ? 120 : 60;

  if (!checkRateLimit(key, max, windowMs)) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many requests" });
  }

  return next();
});

/**
 * Caching middleware for queries (imported from middleware/cache)
 */
import { createCacheMiddleware } from "./middleware/cache";

const cacheMiddleware = createCacheMiddleware(t);

/**
 * Public (unauthenticated) procedure
 *
 * This is the base piece you use to build new queries and mutations on your tRPC API. It does not
 * guarantee that a user querying is authorized, but you can still access user session data if they
 * are logged in.
 */
export const publicProcedure = t.procedure.use(rateLimitMiddleware).use(timingMiddleware).use(cacheMiddleware);

/**
 * Protected (authenticated) procedure
 *
 * If you want a query or mutation to ONLY be accessible to logged in users, use this. It verifies
 * the session is valid and guarantees `ctx.session.user` is not null.
 *
 * @see https://trpc.io/docs/procedures
 */
export const protectedProcedure = t.procedure
  .use(rateLimitMiddleware)
  .use(timingMiddleware)
  .use(cacheMiddleware)
  .use(({ ctx, next }) => {
    const hasNextAuth = !!ctx.session?.user;
    const hasWalletSession =
      Array.isArray(ctx.sessionWallets) && ctx.sessionWallets.length > 0;

    if (!hasNextAuth && !hasWalletSession) {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    }

    // Derive a stable sessionAddress:
    // - Prefer NextAuth user id
    // - Fallback to primaryWallet / first wallet-session address
    let sessionAddress = ctx.sessionAddress ?? null;
    if (hasNextAuth) {
      sessionAddress = ctx.session?.user?.id ?? sessionAddress;
    } else if (!sessionAddress && hasWalletSession) {
      sessionAddress = ctx.sessionWallets[0] ?? null;
    }

    return next({
      ctx: {
        ...ctx,
        // When NextAuth is present, keep the non-nullable session typing;
        // otherwise, leave session as-is but still expose sessionAddress.
        session: hasNextAuth ? { ...ctx.session, user: ctx.session!.user } : ctx.session,
        sessionAddress,
      },
    });
  });
