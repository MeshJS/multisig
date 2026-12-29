import type { PrismaClient, Transaction } from "@prisma/client";
import { z } from "zod";
import { transactionHash } from "../../koios/contracts";
import { submissionState } from "../../koios/transactions";
import { markPayoutsPaid } from "../../task-payout/sync";
import { verifiedCborValidity } from "./history";
import { koiosBase, koiosRows } from "./transport";

const confirmation = z.object({
  tx_hash: transactionHash,
  block_hash: transactionHash,
  block_height: z.number().int().nonnegative(),
  cbor: z.string().min(1),
  valid_contract: z.boolean().optional(),
});

// All rows must belong to a single, already authorized wallet. Only look up
// hashes derived from the stored body, never a caller-supplied hash.
export async function reconcileSubmissions(
  db: PrismaClient,
  transactions: Transaction[],
  signers?: string[],
): Promise<Transaction[]> {
  const candidates = transactions.flatMap((tx) => {
    if (tx.state !== 0) return [];
    const { hash } = submissionState(tx.txJson);
    return hash ? [{ tx, hash }] : [];
  });
  const first = candidates[0]?.tx;
  if (!first) return transactions;

  const result = [...transactions];
  try {
    const addresses =
      signers ??
      (
        await db.wallet.findUnique({
          where: { id: first.walletId },
          select: { signersAddresses: true },
        })
      )?.signersAddresses;
    const signer = addresses?.find((address) => address.trim());
    if (!signer) return transactions;
    const { addressToNetwork } = await import("@/utils/multisigSDK");
    const base = koiosBase(addressToNetwork(signer));
    if (!base) return transactions;
    const { resolveTxHash } = await import("@meshsdk/core-cst");
    const pending = new Map<Transaction, string>();
    for (const { tx, hash } of candidates) {
      if (tx.walletId !== first.walletId) continue;
      try {
        if (resolveTxHash(tx.txCbor) === hash) pending.set(tx, hash);
      } catch {
        // A malformed pending record cannot authorize a status transition.
      }
    }
    if (!pending.size) return transactions;
    const hashes = new Set(pending.values());
    const rows = await koiosRows<unknown>(base, {
      endpoint: "tx_cbor",
      query: {},
      body: { _tx_hashes: [...hashes] },
      retry: false,
      timeoutMs: 3000,
    });
    const outcomes = new Map<string, boolean>();
    for (const row of confirmation.array().parse(rows)) {
      if (!hashes.has(row.tx_hash) || outcomes.has(row.tx_hash))
        return transactions;
      outcomes.set(row.tx_hash, await verifiedCborValidity(row));
    }

    for (const [tx, hash] of pending) {
      const valid = outcomes.get(hash);
      if (valid === undefined) continue;
      const snapshot = JSON.parse(tx.txJson) as {
        multisig: Record<string, unknown>;
      };
      const state = valid ? 1 : 0;
      const data = {
        state,
        txHash: valid ? hash : null,
        txJson: JSON.stringify({
          ...snapshot,
          multisig: {
            ...snapshot.multisig,
            state,
            submitted: valid,
            txHash: hash,
            submissionStatus: valid ? "confirmed" : "rejected",
            submissionError: valid ? null : "On-chain script validation failed",
          },
        }),
      };
      // A signer or another status poll may already have changed this row.
      const updated = await db.transaction.updateMany({
        where: {
          id: tx.id,
          walletId: tx.walletId,
          state: 0,
          updatedAt: tx.updatedAt,
          txCbor: tx.txCbor,
          txJson: tx.txJson,
        },
        data,
      });
      if (!updated.count) continue;
      result[result.indexOf(tx)] = { ...tx, ...data };
      if (valid) {
        try {
          await markPayoutsPaid(db, { transactionId: tx.id, txHash: hash });
        } catch {
          console.error("Failed to mark reconciled task payouts paid", tx.id);
        }
      }
    }
    return result;
  } catch (error) {
    // Preserve any completed writes and keep the remaining inputs reserved.
    console.warn("Could not reconcile pending submissions", {
      walletId: first.walletId,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return result;
  }
}
