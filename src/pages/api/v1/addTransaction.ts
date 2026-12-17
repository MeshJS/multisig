import type { NextApiRequest, NextApiResponse } from "next";
import { csl } from "@meshsdk/core-csl";
import { db } from "@/server/db";
import { verifyJwt, isBotJwt } from "@/lib/verifyJwt";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit, applyBotRateLimit, enforceBodySize } from "@/lib/security/requestGuards";
import { assertBotWalletAccess, botHasScope } from "@/lib/auth/botAccess";
import { walletAccessErrorResponse } from "@/lib/server/v1AccessErrors";
import { createPendingMultisigTransaction } from "@/lib/server/createPendingMultisigTransaction";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  addCorsCacheBustingHeaders(res);

  if (!applyRateLimit(req, res, { keySuffix: "v1/addTransaction" })) {
    return;
  }

  await cors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  if (!enforceBodySize(req, res, 200 * 1024)) {
    return;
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

  // Scope gate before body validation: a scope-less bot gets a clean 403
  // instead of misleading 400s from payload shape checks.
  if (isBotJwt(payload) && !(await botHasScope(db, payload.botId, "multisig:sign"))) {
    return res.status(403).json({ error: "Insufficient scope: multisig:sign required" });
  }

  const session = {
    user: { id: payload.address },
    expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };

  const {
    walletId,
    address,
    txCbor,
    txJson,
    description = "External Tx",
    callbackUrl,
  } = req.body;

  if (!walletId) {
    return res.status(400).json({ error: "Missing required field walletId!" });
  }
  if (!address) {
    return res.status(400).json({ error: "Missing required field address!" });
  }
  if (session.user.id !== address) {
    return res.status(403).json({ error: "Address mismatch" });
  }
  if (!txCbor) {
    return res.status(400).json({ error: "Missing required field txCbor!" });
  }
  if (!txJson) {
    return res.status(400).json({ error: "Missing required field txJson!" });
  }

  // Reject unparseable CBOR/JSON up front so we never persist a row that
  // the transactions page or the Cardano node cannot deserialize (#211).
  if (typeof txCbor !== "string") {
    return res.status(400).json({ error: "Invalid txCbor: must be a hex string" });
  }
  try {
    csl.Transaction.from_hex(txCbor);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(400).json({ error: `Invalid transaction CBOR: ${msg}` });
  }
  if (typeof txJson === "string") {
    try {
      JSON.parse(txJson);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return res.status(400).json({ error: `Invalid txJson: ${msg}` });
    }
  } else if (typeof txJson !== "object" || txJson === null) {
    return res.status(400).json({ error: "Invalid txJson: must be a JSON object or string" });
  }

  let wallet: { id: string; signersAddresses: string[]; numRequiredSigners: number | null; type: string };
  if (isBotJwt(payload)) {
    try {
      const result = await assertBotWalletAccess(db, walletId, payload, true);
      wallet = result.wallet;
    } catch (err) {
      // Only deliberate denials (BotAccessError) are client errors; a database
      // failure during the grant lookup is an outage, answered 500 so the bot
      // retries instead of treating its own wallet as forbidden.
      const failure = walletAccessErrorResponse(err, "v1/addTransaction");
      return res.status(failure.status).json(failure.body);
    }
  } else {
    const w = await db.wallet.findUnique({ where: { id: walletId } });
    const signers = w?.signersAddresses ?? [];
    const isSigner = Array.isArray(signers) && signers.includes(address);
    if (!w || !isSigner) {
      return res.status(403).json({ error: "Not authorized for this wallet" });
    }
    wallet = w;
  }

  const reqSigners = wallet.numRequiredSigners;
  const type = wallet.type;
  // Derive network from the bech32 HRP (human-readable prefix) instead of
  // the older `address.includes("test")` substring check, which would
  // mis-classify any mainnet address whose bech32 body happened to contain
  // the substring "test". Cardano HRPs:
  //   `addr1...` / `stake1...` = mainnet
  //   `addr_test1...` / `stake_test1...` = testnet
  let network: 0 | 1;
  if (/^(addr_test1|stake_test1)/.test(address)) {
    network = 0;
  } else if (/^(addr1|stake1)/.test(address)) {
    network = 1;
  } else {
    return res.status(400).json({ error: "Invalid address" });
  }

  try {
    const newTx = await createPendingMultisigTransaction(db, {
      walletId,
      wallet: { numRequiredSigners: reqSigners, type },
      proposerAddress: address,
      txCbor,
      txJson,
      description,
      network,
    });

    res.status(201).json(newTx);
  } catch (error) {
    console.error("Error creating transaction:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
}
