import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/server/db";
import { verifyJwt, isBotJwt } from "@/lib/verifyJwt";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import {
  applyRateLimit,
  applyBotRateLimit,
  enforceBodySize,
} from "@/lib/security/requestGuards";
import { authorizeWalletSignerForV1Tx } from "@/lib/server/v1WalletAuth";
import { walletAccessErrorResponse } from "@/lib/server/v1AccessErrors";
import { botHasScope } from "@/lib/auth/botAccess";
import { buildMultisigWallet, buildWallet, getWalletType } from "@/utils/common";
import { getTxBuilder } from "@/utils/get-tx-builder";
import {
  buildStakingCertificateActions,
  isValidStakingDRep,
  type StakingActionApi,
} from "@/utils/stakingCertificates";
import { AUTO_ABSTAIN_DREP } from "@/lib/tx-draft/drep";
import { fetchVoteDelegation } from "@/lib/staking/vote-delegation";
import { getProvider } from "@/utils/get-provider";
import { normalizePoolIdForDelegation } from "@/utils/normalizePoolId";
import { resolveWalletScriptAddress } from "@/lib/server/walletScriptAddress";
import { resolveUtxoRefsFromChain } from "@/lib/server/resolveUtxoRefsFromChain";
import { createPendingMultisigTransaction } from "@/lib/server/createPendingMultisigTransaction";
import type { DbWalletWithLegacy } from "@/types/wallet";

const ACTIONS: StakingActionApi[] = [
  "register",
  "deregister",
  "delegate",
  "register_and_delegate",
];

function isStakingActionApi(s: string): s is StakingActionApi {
  return (ACTIONS as string[]).includes(s);
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  addCorsCacheBustingHeaders(res);

  if (!applyRateLimit(req, res, { keySuffix: "v1/botStakeCertificate" })) {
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

  // A JSON `null` body would otherwise throw on the first property read (500).
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
    walletId?: string;
    address?: string;
    action?: string;
    poolId?: string;
    /** "Always Abstain", "Always No Confidence" or drep1... — used when delegating; see the default below. */
    dRep?: string;
    utxoRefs?: { txHash: string; outputIndex: number }[];
    description?: string;
  };

  const walletId = typeof body.walletId === "string" ? body.walletId : "";
  const address = typeof body.address === "string" ? body.address : "";
  const actionRaw = typeof body.action === "string" ? body.action : "";

  if (!walletId) {
    return res.status(400).json({ error: "Missing required field walletId" });
  }
  if (!address) {
    return res.status(400).json({ error: "Missing required field address" });
  }
  if (!isStakingActionApi(actionRaw)) {
    return res.status(400).json({
      error:
        "Invalid or missing action (expected register, deregister, delegate, register_and_delegate)",
    });
  }
  const action = actionRaw;

  if (
    (action === "delegate" || action === "register_and_delegate") &&
    (typeof body.poolId !== "string" || !body.poolId.trim())
  ) {
    return res.status(400).json({ error: "poolId is required for this action" });
  }
  // Optional for backwards compatibility. A delegation leaves the credential
  // with a DRep, as the staking page does, so an omitted dRep means
  // Auto-Abstain — unless the credential already has one, see below.
  const dRepRequested =
    typeof body.dRep === "string" && body.dRep.trim()
      ? body.dRep.trim()
      : undefined;
  const dRep = dRepRequested ?? AUTO_ABSTAIN_DREP;
  if (
    (action === "delegate" || action === "register_and_delegate") &&
    !isValidStakingDRep(dRep)
  ) {
    return res.status(400).json({
      error:
        'Invalid dRep: use "Always Abstain", "Always No Confidence" or a drep1... id',
    });
  }

  try {
    await authorizeWalletSignerForV1Tx(payload, walletId, address);
  } catch (err) {
    const failure = walletAccessErrorResponse(err, "v1/botStakeCertificate");
    return res.status(failure.status).json(failure.body);
  }

  const walletRow = await db.wallet.findUnique({ where: { id: walletId } });
  if (!walletRow) {
    return res.status(404).json({ error: "Wallet not found" });
  }

  const wallet = walletRow as DbWalletWithLegacy;
  if (getWalletType(wallet) !== "sdk") {
    return res.status(400).json({
      error:
        "Stake certificates are only supported for SDK multisig wallets (legacy and Summon are not supported)",
    });
  }

  const mWallet = buildMultisigWallet(wallet);
  if (!mWallet?.stakingEnabled()) {
    return res.status(400).json({
      error: "Staking is not enabled for this wallet (payment/stake key counts)",
    });
  }

  const network = address.includes("test") ? 0 : 1;
  const appWallet = buildWallet(wallet, network);

  const rewardAddress = mWallet.getStakeAddress();
  const stakingScript = appWallet.stakeScriptCbor || mWallet.getStakingScript();
  if (!rewardAddress || !stakingScript) {
    return res.status(400).json({
      error: "Could not derive reward address or staking script for this wallet",
    });
  }

  // A pool re-delegation that names no DRep keeps the existing vote delegation,
  // exactly as the staking page does (`dRepAlreadyDelegated`). Pairing the
  // Auto-Abstain default unconditionally would silently replace a wallet's
  // chosen DRep with Abstain on a call that only meant to change pools — and
  // bots written before `dRep` existed send exactly that call. An explicit
  // dRep is the caller's decision and is always applied. register_and_delegate
  // needs no lookup: an unregistered credential has no vote delegation.
  let dRepAlreadyDelegated = false;
  if (action === "delegate" && !dRepRequested) {
    try {
      dRepAlreadyDelegated =
        (await fetchVoteDelegation(getProvider(network), rewardAddress)) !==
        null;
    } catch (e) {
      // Keep upstream error details out of the response.
      console.error("botStakeCertificate DRep delegation lookup failed:", e);
      return res.status(502).json({
        error:
          "Could not check the wallet's current DRep delegation; pass dRep explicitly or retry",
      });
    }
  }

  let spendAddress: string;
  try {
    spendAddress = resolveWalletScriptAddress(wallet, address);
  } catch (e) {
    return res.status(500).json({
      error:
        e instanceof Error ? e.message : "Wallet script address resolution failed",
    });
  }

  const resolved = await resolveUtxoRefsFromChain({
    network,
    utxoRefs: body.utxoRefs ?? [],
    expectedSpendAddress: spendAddress,
  });
  if ("error" in resolved) {
    return res.status(resolved.status).json({ error: resolved.error });
  }
  const { utxos } = resolved;

  let poolHex = "";
  if (action === "delegate" || action === "register_and_delegate") {
    try {
      poolHex = normalizePoolIdForDelegation(body.poolId!);
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "Invalid poolId",
      });
    }
  }

  const txBuilder = await getTxBuilder(network);
  const spendScriptCbor = mWallet.getScript().scriptCbor || appWallet.scriptCbor;
  for (const utxo of utxos) {
    txBuilder.txIn(
      utxo.input.txHash,
      utxo.input.outputIndex,
      utxo.output.amount,
      utxo.output.address,
    );
    txBuilder.txInScript(spendScriptCbor);
  }

  const certActions = buildStakingCertificateActions({
    txBuilder,
    rewardAddress,
    stakingScript,
    poolHex,
    dRep,
    dRepAlreadyDelegated,
  });
  certActions[action].execute();
  txBuilder.changeAddress(mWallet.getScript().address);

  let txHex: string;
  let txJson: unknown;
  try {
    txHex = await txBuilder.complete();
    txJson = txBuilder.meshTxBuilderBody;
  } catch (e) {
    console.error("botStakeCertificate complete error:", e);
    return res.status(500).json({
      error: e instanceof Error ? e.message : "Failed to build transaction",
    });
  }

  const description =
    typeof body.description === "string" && body.description.trim()
      ? body.description.trim()
      : dRepAlreadyDelegated
        ? "Delegate stake."
        : certActions[action].description;

  try {
    const newTx = await createPendingMultisigTransaction(db, {
      walletId,
      wallet: {
        numRequiredSigners: walletRow.numRequiredSigners,
        type: walletRow.type,
      },
      proposerAddress: address,
      // The server built the body. The proposer still needs to sign it.
      initialSignedAddresses: [],
      notificationCreatorAddress: null,
      txCbor: txHex,
      txJson,
      description,
      network,
    });
    return res.status(201).json(newTx);
  } catch (error) {
    console.error("botStakeCertificate persist error:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
