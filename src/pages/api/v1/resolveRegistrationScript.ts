import type { NextApiRequest, NextApiResponse } from "next";
import { deserializeAddress } from "@meshsdk/core";
import { getProvider } from "@/utils/get-provider";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit } from "@/lib/security/requestGuards";
import { isProviderNotFoundError } from "@/lib/server/providerErrors";

export type RegistrationScriptCandidate = {
  address: string;
  scriptHash: string;
  stakeCredentialHash: string | null;
  scriptJson: unknown;
};

export type ResolveRegistrationScriptResponse = {
  txHash: string;
  candidates: RegistrationScriptCandidate[];
  /** True when the tx held more script addresses than were looked up. */
  truncated: boolean;
};

/**
 * Most distinct script hashes resolved per request. A registration this app
 * creates touches one script address (the multisig paying itself), but the
 * tx hash is caller-chosen and public: without a cap, one request for a tx
 * with hundreds of script outputs became hundreds of provider calls on the
 * deployment's key, made one after another until the function timed out.
 * A registration built by this app has exactly one script address, so it is
 * always within the cap. A foreign registration batched with payments to many
 * other scripts can fall outside it; `truncated` tells the client so.
 * Keep the number in src/utils/swagger.ts in step.
 */
export const MAX_SCRIPT_LOOKUPS = 8;

/**
 * Resolves the native script(s) of a CIP-0146 registration transaction.
 *
 * The 1854 metadata carries participants and types but not the script
 * itself (threshold, policy). A registration created by this app
 * self-spends from the multisig address, so the script-credential
 * address appears in the transaction's UTxOs and the timelock JSON is
 * indexed by the provider under /scripts/{hash}/json. Each candidate is
 * a distinct script-payment address seen in the transaction; the client
 * picks the one whose sig key hashes match the registration's
 * participants.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  addCorsCacheBustingHeaders(res);

  if (
    !applyRateLimit(req, res, {
      keySuffix: "v1/resolveRegistrationScript",
      maxRequests: 30,
    })
  ) {
    return;
  }

  await cors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const { txHash, network = "1" } = req.query;

  if (typeof txHash !== "string" || !/^[0-9a-f]{64}$/i.test(txHash)) {
    return res
      .status(400)
      .json({ error: "Missing or invalid txHash parameter" });
  }

  const networkId = parseInt(network as string, 10);
  if (networkId !== 0 && networkId !== 1) {
    return res.status(400).json({ error: "Invalid network (expected 0 or 1)" });
  }

  const provider = getProvider(networkId);
  const normalizedTxHash = txHash.toLowerCase();

  try {
    const utxoInfo = await provider.get(`/txs/${normalizedTxHash}/utxos`);
    const outputs: { address?: string }[] = Array.isArray(utxoInfo?.outputs)
      ? utxoInfo.outputs
      : [];
    const inputs: { address?: string }[] = Array.isArray(utxoInfo?.inputs)
      ? utxoInfo.inputs
      : [];

    // Outputs first: a self-spend registration always pays change back to
    // the multisig address. Inputs cover txs that only spent from it.
    const addresses = Array.from(
      new Set(
        [...outputs, ...inputs]
          .map((entry) => entry?.address)
          .filter((addr): addr is string => typeof addr === "string"),
      ),
    );

    // Distinct script addresses in tx order, stopping one past the cap so
    // the response can say whether anything was left out.
    const scripts: Omit<RegistrationScriptCandidate, "scriptJson">[] = [];
    const seenScriptHashes = new Set<string>();
    for (const address of addresses) {
      if (scripts.length > MAX_SCRIPT_LOOKUPS) break;
      let scriptHash: string | undefined;
      let stakeCredentialHash: string | null = null;
      try {
        const parts = deserializeAddress(address);
        scriptHash = parts.scriptHash || undefined;
        stakeCredentialHash =
          parts.stakeScriptCredentialHash || parts.stakeCredentialHash || null;
      } catch {
        continue;
      }
      if (!scriptHash || seenScriptHashes.has(scriptHash)) continue;
      seenScriptHashes.add(scriptHash);
      scripts.push({ address, scriptHash, stakeCredentialHash });
    }
    const truncated = scripts.length > MAX_SCRIPT_LOOKUPS;
    const lookups = scripts.slice(0, MAX_SCRIPT_LOOKUPS);

    // The lookups are independent: run them together so the response waits
    // for the slowest one, not the sum of all of them. Promise.all keeps the
    // tx order, so the answer is deterministic.
    const resolved = await Promise.all(
      lookups.map(async (script) => {
        try {
          const scriptInfo = await provider.get(
            `/scripts/${script.scriptHash}/json`,
          );
          if (!scriptInfo?.json) return null; // Plutus or unavailable
          return { ...script, scriptJson: scriptInfo.json as unknown };
        } catch (error) {
          if (isProviderNotFoundError(error)) return null;
          throw error;
        }
      }),
    );
    const candidates = resolved.filter(
      (candidate): candidate is RegistrationScriptCandidate =>
        candidate !== null,
    );

    // Script content is immutable per tx hash — cache aggressively.
    res.setHeader(
      "Cache-Control",
      "public, max-age=300, stale-while-revalidate=600",
    );
    const response: ResolveRegistrationScriptResponse = {
      txHash: normalizedTxHash,
      candidates,
      truncated,
    };
    res.status(200).json(response);
  } catch (error) {
    if (isProviderNotFoundError(error)) {
      res.setHeader(
        "Cache-Control",
        "public, max-age=60, stale-while-revalidate=120",
      );
      return res
        .status(200)
        .json({ txHash: normalizedTxHash, candidates: [], truncated: false });
    }
    console.error("resolveRegistrationScript error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
}
