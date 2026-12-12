import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
//get all utxos for wallet
//get all pending txs for the wallet
//remove all wallet input utxos found in pending txs from the whole pool of txs.
import type { Wallet as DbWallet } from "@prisma/client";
import type { NextApiRequest, NextApiResponse } from "next";
import { getProvider } from "@/utils/get-provider";
import { addressToNetwork } from "@/utils/multisigSDK";
import type { UTxO } from "@meshsdk/core";
import { createCaller } from "@/server/api/root";
import { db } from "@/server/db";
import { verifyJwt, isBotJwt } from "@/lib/verifyJwt";
import { type DbWalletWithLegacy } from "@/types/wallet";
import { applyRateLimit, applyBotRateLimit } from "@/lib/security/requestGuards";
import { getClientIP } from "@/lib/security/rateLimit";
import { assertBotWalletAccess, getBotWalletAccess } from "@/lib/auth/botAccess";
import { resolveWalletScriptAddress } from "@/lib/server/walletScriptAddress";
import {
  isWalletAccessDenial,
  walletAccessErrorResponse,
} from "@/lib/server/v1AccessErrors";
import { isProviderNotFoundError } from "@/lib/server/providerErrors";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  // Add cache-busting headers for CORS
  addCorsCacheBustingHeaders(res);
  
  if (!applyRateLimit(req, res, { keySuffix: "v1/freeUtxos" })) {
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
  };

  const caller = createCaller({
    db,
    session,
    sessionAddress: payload.address,
    sessionWallets: [payload.address],
    primaryWallet: payload.address,
    ip: getClientIP(req),
  });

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
    let pendingTxsResult: Awaited<ReturnType<ReturnType<typeof createCaller>["transaction"]["getPendingTransactions"]>>;
    let walletFetch: DbWallet | null;

    if (isBotJwt(payload)) {
      const access = await getBotWalletAccess(db, walletId, payload.botId);
      if (!access.allowed) {
        // Convention: 404 = unknown wallet, 403 = known but not permitted.
        return access.reason === "wallet_not_found"
          ? res.status(404).json({ error: "Wallet not found" })
          : res.status(403).json({ error: "Not authorized for this wallet" });
      }
      pendingTxsResult = await db.transaction.findMany({
        where: { walletId, state: 0 },
      });
      const result = await assertBotWalletAccess(db, walletId, payload, false);
      walletFetch = result.wallet as DbWallet;
    } else {
      // The tRPC procedures throw TRPCError NOT_FOUND / FORBIDDEN when the
      // caller may not read this wallet. Answer those 404/403 like the bot
      // path does; the catch-all below would report them as a 500, which
      // bots and MCP clients treat as transient and retry.
      try {
        pendingTxsResult = await caller.transaction.getPendingTransactions({
          walletId,
        });
        if (!pendingTxsResult) {
          return res.status(500).json({ error: "Wallet could not fetch pending Txs" });
        }
        walletFetch = await caller.wallet.getWallet({
          walletId,
          address,
        });
      } catch (error) {
        if (!isWalletAccessDenial(error)) throw error;
        const { status, body } = walletAccessErrorResponse(error, "v1/freeUtxos");
        return res.status(status).json(body);
      }
    }

    if (!walletFetch) {
      return res.status(404).json({ error: "Wallet not found" });
    }
    let addr: string;
    try {
      addr = resolveWalletScriptAddress(
        walletFetch as DbWalletWithLegacy,
        address,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      return res.status(500).json({
        error: `Wallet script address resolution failed: ${message}`,
      });
    }
    const network = addressToNetwork(addr);

    const blockchainProvider = getProvider(network);
    const fresh = req.query.fresh === "true";

    let utxos: UTxO[];
    try {
      if (fresh) {
        utxos = await blockchainProvider.fetchAddressUTxOs(addr);
      } else {
        const { cachedFetchAddressUTxOs } = await import("@/utils/blockchain-cache");
        try {
          utxos = await cachedFetchAddressUTxOs(blockchainProvider, addr, network);
        } catch (cacheError) {
          if (isProviderNotFoundError(cacheError)) {
            utxos = [];
          } else {
            console.warn("cached freeUtxos fetch failed; retrying without cache", {
              message: (cacheError as Error)?.message,
            });
            utxos = await blockchainProvider.fetchAddressUTxOs(addr);
          }
        }
      }
    } catch (providerError) {
      if (isProviderNotFoundError(providerError)) {
        utxos = [];
      } else {
        throw providerError;
      }
    }

    const blockedUtxos: { hash: string; index: number }[] =
      pendingTxsResult.flatMap((m): { hash: string; index: number }[] => {
        try {
          const txJson: {
            inputs: { txIn: { txHash: string; txIndex: number } }[];
            multisig?: { submissionError?: string | null };
          } = JSON.parse(m.txJson);
          // A tx that was broadcast but rejected by the node has a submissionError.
          // Its inputs are still unspent on-chain — don't block them.
          if (txJson.multisig?.submissionError) return [];
          return txJson.inputs.map((n) => ({
            hash: n.txIn.txHash,
            index: n.txIn.txIndex,
          }));
        } catch (e) {
          console.error("Failed to parse txJson:", m.txJson, e);
          return [];
        }
      });

    const freeUtxos = utxos.filter(
      (utxo) =>
        !blockedUtxos.some(
          (bU) =>
            bU.hash === utxo.input.txHash &&
            bU.index === utxo.input.outputIndex,
        ),
    );

    // Flag UTxOs that carry a proxy auth token so callers doing coin selection
    // can tell a plain funding UTxO from a proxy permission token. Every proxy
    // row counts, active or not: the DB flag says nothing about whether tokens
    // still exist on-chain. The builders conserve tokens regardless, but bots
    // should still pass only the single token UTxO they intend to use per action.
    const walletProxies = await db.proxy.findMany({
      where: { walletId },
      select: { authTokenId: true },
    });
    const authTokenIds = new Set(walletProxies.map((p) => p.authTokenId));
    const freeUtxosWithAuthTokenFlag = freeUtxos.map((utxo) => {
      const authTokenId =
        (utxo.output?.amount ?? []).find((asset) => authTokenIds.has(asset.unit))?.unit ??
        null;
      return { ...utxo, authToken: authTokenId !== null, authTokenId };
    });

    res.setHeader(
      "Cache-Control",
      fresh ? "no-store" : "public, s-maxage=30, stale-while-revalidate=60",
    );
    res.status(200).json(freeUtxosWithAuthTokenFlag);
  } catch (error) {
    console.error("Error in freeUtxos handler", {
      message: (error as Error)?.message,
      stack: (error as Error)?.stack,
    });
    res.status(500).json({ error: "Internal Server Error" });
  }
}
