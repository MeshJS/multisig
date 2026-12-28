import type { NextApiRequest, NextApiResponse } from "next";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { verifyJwt, isBotJwt } from "@/lib/verifyJwt";
import { applyRateLimit, applyBotRateLimit } from "@/lib/security/requestGuards";
import { fetchStakeAccountStatus } from "@/lib/staking/stake-account-status";
import { getProvider } from "@/utils/get-provider";

/**
 * Reject malformed reward address paths before calling the account reader.
 */
const REWARD_ADDRESS = /^(stake|stake_test)1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{53}$/;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  addCorsCacheBustingHeaders(res);
  if (!applyRateLimit(req, res, { keySuffix: "v1/stakeAccountInfo" })) return;
  await cors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method Not Allowed" });

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Unauthorized - Missing or malformed Authorization header (expected: Bearer <token>)" });

  const payload = verifyJwt(token);
  if (!payload) return res.status(401).json({ error: "Invalid or expired token" });
  if (isBotJwt(payload) && !applyBotRateLimit(req, res, payload.botId)) return;

  const { stakeAddress } = req.query;
  const parsed =
    typeof stakeAddress === "string" ? REWARD_ADDRESS.exec(stakeAddress.trim()) : null;
  if (!parsed) {
    return res.status(400).json({ error: "Missing or invalid stakeAddress parameter" });
  }

  const network = parsed[1] === "stake_test" ? 0 : 1;
  const provider = getProvider(network);

  try {
    // Never-registered accounts come back as inactive.
    const info = await fetchStakeAccountStatus(provider, parsed[0]);
    return res.status(200).json(info);
  } catch (e) {
    console.error("stakeAccountInfo error:", e);
    return res.status(500).json({ error: "Failed to fetch stake account info" });
  }
}
