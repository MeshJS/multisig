import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { verifyJwt, isBotJwt } from "@/lib/verifyJwt";
import { createCaller } from "@/server/api/root";
import { db } from "@/server/db";
import type { NextApiRequest, NextApiResponse } from "next";
import { applyRateLimit, applyBotRateLimit } from "@/lib/security/requestGuards";
import { getClientIP } from "@/lib/security/rateLimit";
import { getBotWalletAccess } from "@/lib/auth/botAccess";
import { reconcileSubmissions } from "@/lib/server/koios/reconciliation";
import {
  isWalletAccessDenial,
  walletAccessErrorResponse,
} from "@/lib/server/v1AccessErrors";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  // Add cache-busting headers for CORS
  addCorsCacheBustingHeaders(res);

  if (!applyRateLimit(req, res, { keySuffix: "v1/pendingTransactions" })) {
    return;
  }

  await cors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Unauthorized - Missing or malformed Authorization header (expected: Bearer <token>)" });
  }

  const payload = verifyJwt(token);
  if (!payload) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  if (isBotJwt(payload) && !applyBotRateLimit(req, res, payload.botId)) {
    return;
  }

  const session = {
    user: { id: payload.address },
    expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  } as const;

  const { walletId, address } = req.query;

  if (typeof address !== "string") {
    return res.status(400).json({ error: "Invalid address parameter" });
  }
  if (payload.address !== address) {
    return res.status(403).json({ error: "Address mismatch" });
  }
  if (typeof walletId !== "string") {
    return res.status(400).json({ error: "Invalid walletId parameter" });
  }

  try {
    if (isBotJwt(payload)) {
      const access = await getBotWalletAccess(db, walletId, payload.botId);
      if (!access.allowed) {
        // Convention: 404 = unknown wallet, 403 = known but not permitted.
        return access.reason === "wallet_not_found"
          ? res.status(404).json({ error: "Wallet not found" })
          : res.status(403).json({ error: "Not authorized for this wallet" });
      }
      const pendingTransactions = await db.transaction.findMany({
        where: { walletId, state: 0 },
      });
      const checked = await reconcileSubmissions(db, pendingTransactions);
      return res.status(200).json(checked.filter((tx) => tx.state !== 1));
    }

    const caller = createCaller({
      db,
      session,
      sessionAddress: payload.address,
      sessionWallets: [payload.address],
      primaryWallet: payload.address,
      ip: getClientIP(req),
    });

    // getWallet throws TRPCError FORBIDDEN when the caller is not a signer —
    // including for an unknown walletId, since it filters on signers, so a
    // human caller gets 403 there rather than the bot path's 404. That is a
    // denial, not a server fault: answer it 403 instead of letting the
    // catch-all turn it into a 500 (which bots and MCP clients retry).
    // Anything else still falls through to the 500.
    try {
      const wallet = await caller.wallet.getWallet({ walletId, address });
      if (!wallet) {
        return res.status(404).json({ error: "Wallet not found" });
      }

      const pendingTransactions =
        await caller.transaction.getPendingTransactions({ walletId });

      return res.status(200).json(pendingTransactions);
    } catch (error) {
      if (!isWalletAccessDenial(error)) throw error;
      const { status, body } = walletAccessErrorResponse(
        error,
        "v1/pendingTransactions",
      );
      return res.status(status).json(body);
    }
  } catch (error) {
    console.error("Error in pendingTransactions handler", {
      message: (error as Error)?.message,
      stack: (error as Error)?.stack,
    });
    return res.status(500).json({ error: "Internal Server Error" });
  }
}

