import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/server/db";
import { getGovernanceReader } from "@/lib/koios/governance";
import { fetchDrepStatus } from "@/lib/governance/drep-status";
import { verifyJwt, isBotJwt } from "@/lib/verifyJwt";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit, applyBotRateLimit } from "@/lib/security/requestGuards";
import { authorizeProxyReadForV1, loadActiveProxyForWallet } from "@/lib/server/proxyAccess";
import { walletAccessErrorResponse, proxyLookupErrorResponse } from "@/lib/server/v1AccessErrors";
import {
  deriveProxyScripts,
  proxyStakeCredentialFromAddress,
} from "@/lib/server/proxyTxBuilders";
import type { UtxoRef } from "@/lib/server/proxyUtxos";

function parseParamUtxo(value: string): UtxoRef | null {
  try {
    const parsed = JSON.parse(value) as Partial<UtxoRef>;
    if (
      typeof parsed.txHash === "string" &&
      typeof parsed.outputIndex === "number" &&
      Number.isInteger(parsed.outputIndex)
    ) {
      return { txHash: parsed.txHash, outputIndex: parsed.outputIndex };
    }
  } catch {
    return null;
  }
  return null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  addCorsCacheBustingHeaders(res);

  if (!applyRateLimit(req, res, { keySuffix: "v1/proxyDRepInfo" })) {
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

  const walletId = typeof req.query.walletId === "string" ? req.query.walletId : "";
  const address = typeof req.query.address === "string" ? req.query.address : "";
  const proxyId = typeof req.query.proxyId === "string" ? req.query.proxyId : "";
  if (!walletId || !address || !proxyId) {
    return res.status(400).json({ error: "walletId, address, and proxyId are required" });
  }

  try {
    await authorizeProxyReadForV1({ db, payload, walletId, address });
  } catch (error) {
    const failure = walletAccessErrorResponse(error, "v1/proxyDRepInfo");
    return res.status(failure.status).json(failure.body);
  }

  let proxy;
  try {
    proxy = await loadActiveProxyForWallet({ db, walletId, proxyId });
  } catch (error) {
    const failure = proxyLookupErrorResponse(error, "v1/proxyDRepInfo");
    return res.status(failure.status).json(failure.body);
  }

  const paramUtxo = parseParamUtxo(proxy.paramUtxo);
  if (!paramUtxo) {
    return res.status(500).json({ error: "Stored proxy paramUtxo is invalid" });
  }

  const network: 0 | 1 = address.includes("test") ? 0 : 1;
  const scripts = deriveProxyScripts({
    paramUtxo,
    network,
    stake: proxyStakeCredentialFromAddress(proxy.proxyAddress),
  });
  if (scripts.authTokenId !== proxy.authTokenId || scripts.proxyAddress !== proxy.proxyAddress) {
    return res.status(409).json({ error: "Stored proxy metadata does not match derived scripts" });
  }

  try {
    const { active } = await fetchDrepStatus(getGovernanceReader(network), scripts.dRepId);
    return res.status(200).json({ active, dRepId: scripts.dRepId });
  } catch (error) {
    console.error("proxyDRepInfo error:", error);
    return res.status(500).json({ error: "Failed to fetch proxy DRep info" });
  }
}
