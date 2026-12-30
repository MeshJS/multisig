import { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { csl } from "@meshsdk/core-csl";
import { resolveTxHash } from "@meshsdk/core-cst";
import { resolvePaymentKeyHash } from "@meshsdk/core";
import { buildWallet } from "@/utils/common";
import { getProvider } from "@/utils/get-provider";
import { addressToNetwork } from "@/utils/multisigSDK";

import { createTRPCRouter, protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/lib/observability/audit";
import { assertWalletAccess } from "@/server/api/auth";
import {
  enqueueSignatureRequiredNotifications,
  enqueueThresholdReachedNotifications,
} from "@/lib/notifications/center";
import { cancelPayoutsForTransaction, markPayoutsPaid } from "@/lib/task-payout/sync";
import { auditPendingTxForProxyWallet } from "@/lib/server/proxyAuthTokenAudit";
import { reconcileSubmissions } from "@/lib/server/koios/reconciliation";
import { submissionState, SubmissionUnknown } from "@/lib/koios/transactions";
import { transactionHash } from "@/lib/koios/contracts";

export const TRANSACTION_CHANGED_MESSAGE =
  "This transaction changed while you were signing. Refresh it and try again.";

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function normalizeHex(value: string): string {
  const trimmed = value.trim().toLowerCase().replace(/^0x/, "");
  if (trimmed.length === 0 || trimmed.length % 2 !== 0 || !/^[0-9a-f]+$/.test(trimmed)) {
    throw new Error("Invalid hex string");
  }
  return trimmed;
}

const originalFundsInput = z.object({
  walletId: z.string().min(1),
  source: z.string().min(1).max(120).optional(),
  network: z.union([z.literal(0), z.literal(1)]),
});

export const transactionRouter = createTRPCRouter({
  originalFunds: protectedProcedure
    .input(originalFundsInput.extend({ review: z.boolean() }))
    .query(async ({ ctx, input }) => {
      const { originalFunds } = await import("@/lib/server/originalFunds");
      return originalFunds(ctx, input);
    }),

  proposeOriginalTransfer: protectedProcedure
    .input(originalFundsInput.extend({ hash: z.string().regex(/^[a-f0-9]{64}$/) }))
    .mutation(async ({ ctx, input }) => {
      const { proposeOriginalTransfer } = await import("@/lib/server/originalFunds");
      return proposeOriginalTransfer(ctx, input);
    }),

  createTransaction: protectedProcedure
    .input(
      z.object({
        walletId: z.string(),
        txJson: z.string().min(1),
        signedAddresses: z.array(z.string()),
        txCbor: z.string().min(1),
        state: z.number(),
        description: z.string().optional(),
        txHash: z.string().optional(),
        /**
         * Atomically deletes this pending transaction in the same database
         * transaction that creates the new one — the "edit pending tx" flow.
         * `knownSignedCount` is the signature count the user confirmed
         * discarding; more signatures having arrived since is a conflict.
         */
        replaces: z
          .object({
            transactionId: z.string(),
            knownSignedCount: z.number().int().nonnegative(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const wallet = await assertWalletAccess(ctx, input.walletId);
      const sessionAddress = ctx.session?.user?.id ?? ctx.sessionAddress ?? null;

      // Proxy safety: never persist a pending transaction that would move one of
      // this wallet's proxy auth tokens away from the wallet address (or burn them
      // while the proxy still holds funds). Co-signers must never see such a tx.
      const proxyAuditError = await auditPendingTxForProxyWallet(ctx.db, {
        wallet,
        signerAddress: sessionAddress ?? input.signedAddresses[0] ?? "",
        txCbor: input.txCbor,
        context: "transaction.createTransaction",
      });
      if (proxyAuditError) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: proxyAuditError });
      }

      const data = {
        walletId: input.walletId,
        txJson: input.txJson,
        signedAddresses: input.signedAddresses,
        rejectedAddresses: [],
        txCbor: input.txCbor,
        state: input.state,
        description: input.description,
        txHash: input.txHash,
      };
      const tx = input.replaces
        ? await ctx.db.$transaction(async (db) => {
            const replaces = input.replaces!;
            const old = await db.transaction.findUnique({
              where: { id: replaces.transactionId },
            });
            if (!old || old.walletId !== input.walletId) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "The transaction being replaced no longer exists",
              });
            }
            if (old.state !== 0) {
              throw new TRPCError({
                code: "CONFLICT",
                message: "The transaction being replaced was already submitted",
              });
            }
            if (submissionState(old.txJson).status === "unknown") {
              throw new TRPCError({ code: "CONFLICT", message: "Waiting for transaction confirmation" });
            }
            if (old.signedAddresses.length > replaces.knownSignedCount) {
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "New signatures were collected while you were editing",
              });
            }
            // The replacement carries no task link; the tasks become payable again.
            await cancelPayoutsForTransaction(db, old.id);
            await db.transaction.delete({ where: { id: old.id } });
            return db.transaction.create({ data });
          })
        : await ctx.db.transaction.create({ data });
      if (input.replaces) {
        void audit(ctx.db, {
          actorAddress: sessionAddress,
          actorType: "user",
          action: "transaction.delete",
          resourceType: "transaction",
          resourceId: input.replaces.transactionId,
          ip: ctx.ip ?? null,
          outcome: "success",
          metadata: { walletId: input.walletId, replacedBy: tx.id },
        });
      }
      void audit(ctx.db, {
        actorAddress: sessionAddress,
        actorType: "user",
        action: "transaction.create",
        resourceType: "transaction",
        resourceId: tx.id,
        ip: ctx.ip ?? null,
        outcome: "success",
        metadata: {
          walletId: input.walletId,
          state: input.state,
          txHash: input.txHash ?? null,
          initialSigners: input.signedAddresses.length,
          replaces: input.replaces?.transactionId ?? null,
        },
      });
      if (tx.state === 0) {
        try {
          await enqueueSignatureRequiredNotifications(ctx.db, {
            wallet,
            resourceType: "transaction",
            resourceId: tx.id,
            signedAddresses: tx.signedAddresses,
            rejectedAddresses: tx.rejectedAddresses,
            creatorAddress: sessionAddress,
            description: tx.description,
            txJson: tx.txJson,
          });
        } catch (error) {
          console.error("Failed to enqueue transaction notifications", error);
        }
      }
      return tx;
    }),

  updateTransaction: protectedProcedure
    .input(
      z.object({
        transactionId: z.string(),
        signedAddresses: z.array(z.string()),
        rejectedAddresses: z.array(z.string()),
        txCbor: z.string().min(1),
        state: z.number(),
        txHash: z.string().optional(),
        uncertainHash: transactionHash.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const tx = await ctx.db.transaction.findUnique({ where: { id: input.transactionId } });
      if (!tx) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Transaction not found" });
      }
      const wallet = await assertWalletAccess(ctx, tx.walletId);
      const sessionAddress = ctx.session?.user?.id ?? ctx.sessionAddress ?? null;

      if (tx.state === 0 && submissionState(tx.txJson).status === "unknown") {
        throw new TRPCError({ code: "CONFLICT", message: "Waiting for transaction confirmation" });
      }
      let uncertainJson: string | undefined;
      // A submission record is already on its way to the chain, so it is
      // merged rather than written over: when the card retries one after
      // losing a race (transactionUpdateConflict.ts), its lists are stale and
      // must not erase a signature or rejection recorded in between. Without
      // a race the client's lists already contain the row's.
      const signedAddresses = input.uncertainHash
        ? [...new Set([...tx.signedAddresses, ...input.signedAddresses])]
        : input.signedAddresses;
      const rejectedAddresses = input.uncertainHash
        ? [...new Set([...tx.rejectedAddresses, ...input.rejectedAddresses])]
        : input.rejectedAddresses;
      if (input.uncertainHash) {
        if (tx.state !== 0 || input.state !== 0 || input.txHash ||
            resolveTxHash(tx.txCbor) !== input.uncertainHash ||
            resolveTxHash(input.txCbor) !== input.uncertainHash) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Submission does not match the pending transaction" });
        }
        const snapshot = JSON.parse(tx.txJson) as { multisig?: Record<string, unknown> };
        uncertainJson = JSON.stringify({
          ...snapshot,
          multisig: {
            ...snapshot.multisig,
            signedAddresses,
            state: 0,
            submitted: false,
            submissionStatus: "unknown",
            expectedTxHash: input.uncertainHash,
            submissionError: new SubmissionUnknown(input.uncertainHash).message,
          },
        });
      }

      // Proxy safety (UI signing path): when a signature is being added, refuse to
      // record it if the transaction would move one of this wallet's proxy auth
      // tokens away from the wallet address. Mirrors v1 signTransaction.
      const addsSignature = input.signedAddresses.some(
        (addr) => !tx.signedAddresses.includes(addr),
      );
      if (addsSignature) {
        const proxyAuditError = await auditPendingTxForProxyWallet(ctx.db, {
          wallet,
          signerAddress: sessionAddress ?? input.signedAddresses[0] ?? "",
          txCbor: input.txCbor,
          context: "transaction.updateTransaction",
        });
        if (proxyAuditError) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: proxyAuditError });
        }
      }

      // The client builds signedAddresses and txCbor from the row it last read,
      // so the write only lands if nobody (another signer, a status poll that
      // reconciled the row) changed it since. Prisma reports a lost race as
      // P2025; without this mapping it surfaces as a 500 whose message is
      // Prisma's query dump, and the signer cannot tell a race from a crash.
      const updated = await ctx.db.transaction
        .update({
          where: {
            id: input.transactionId,
            updatedAt: tx.updatedAt,
          },
          data: {
            ...(uncertainJson ? { txJson: uncertainJson } : {}),
            signedAddresses,
            rejectedAddresses,
            txCbor: input.txCbor,
            state: input.state,
            txHash: input.txHash,
          },
        })
        .catch((error: unknown) => {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2025"
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message: TRANSACTION_CHANGED_MESSAGE,
            });
          }
          throw error;
        });
      if (input.state === 1 && tx.state !== 1) {
        try {
          await markPayoutsPaid(ctx.db, { transactionId: tx.id, txHash: updated.txHash });
        } catch (error) {
          console.error("Failed to mark task payouts paid", error);
        }
      }
      try {
        await enqueueThresholdReachedNotifications(ctx.db, {
          wallet,
          resourceType: "transaction",
          resourceId: tx.id,
          previousSignedAddresses: tx.signedAddresses,
          signedAddresses: updated.signedAddresses,
          actorAddress: sessionAddress,
          description: tx.description,
          txJson: tx.txJson,
          txHash: updated.txHash ?? tx.txHash,
        });
      } catch (error) {
        console.error("Failed to enqueue threshold notifications", error);
      }
      const justSigned =
        sessionAddress !== null &&
        input.signedAddresses.includes(sessionAddress) &&
        !tx.signedAddresses.includes(sessionAddress);
      const justRejected =
        sessionAddress !== null &&
        input.rejectedAddresses.includes(sessionAddress) &&
        !tx.rejectedAddresses.includes(sessionAddress);
      const submitted = !tx.txHash && Boolean(input.txHash);
      void audit(ctx.db, {
        actorAddress: sessionAddress,
        actorType: "user",
        action: submitted
          ? "transaction.submit"
          : justRejected
            ? "transaction.reject"
            : justSigned
              ? "transaction.sign"
              : "transaction.update",
        resourceType: "transaction",
        resourceId: input.transactionId,
        ip: ctx.ip ?? null,
        outcome: "success",
        metadata: {
          walletId: tx.walletId,
          state: input.state,
          signersCount: signedAddresses.length,
          rejectionsCount: rejectedAddresses.length,
          txHash: input.txHash ?? null,
        },
      });
      return updated;
    }),

  deleteTransaction: protectedProcedure
    .input(z.object({ transactionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const tx = await ctx.db.transaction.findUnique({ where: { id: input.transactionId } });
      if (!tx) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Transaction not found" });
      }
      await assertWalletAccess(ctx, tx.walletId);
      const sessionAddress = ctx.session?.user?.id ?? ctx.sessionAddress ?? null;
      const deleted = await ctx.db.$transaction(async (db) => {
        // Task payouts pointing at this transaction are cancelled with it, so
        // the tasks become payable again.
        await cancelPayoutsForTransaction(db, input.transactionId);
        return db.transaction.delete({
          where: {
            id: input.transactionId,
          },
        });
      });
      void audit(ctx.db, {
        actorAddress: sessionAddress,
        actorType: "user",
        action: "transaction.delete",
        resourceType: "transaction",
        resourceId: input.transactionId,
        ip: ctx.ip ?? null,
        outcome: "success",
        metadata: { walletId: tx.walletId },
      });
      return deleted;
    }),

  // Read-only queries require authenticated session whose address is a signer/owner
  getAllTransactions: protectedProcedure
    .input(z.object({ walletId: z.string() }))
    .query(async ({ ctx, input }) => {
      await assertWalletAccess(ctx, input.walletId);
      return await ctx.db.transaction.findMany({
        where: {
          walletId: input.walletId,
          state: 1,
        },
        orderBy: {
          createdAt: "desc",
        },
      });
    }),

  getPendingTransactions: protectedProcedure
    .input(z.object({ walletId: z.string() }))
    .query(async ({ ctx, input }) => {
      const wallet = await assertWalletAccess(ctx, input.walletId);
      const pending = await ctx.db.transaction.findMany({
        where: {
          walletId: input.walletId,
          state: 0,
        },
        orderBy: {
          createdAt: "desc",
        },
      });
      const checked = await reconcileSubmissions(ctx.db, pending, wallet.signersAddresses);
      return checked.filter((tx) => tx.state === 0);
    }),

  /**
   * Pre-signature proxy audit for the browser. The UI calls this before asking the
   * connected wallet for a witness, because the final signer submits to the chain
   * before `updateTransaction` runs and a server-side refusal would come too late.
   * Returns `{ error: null }` when the transaction is safe to sign.
   */
  preSignProxyAudit: protectedProcedure
    .input(z.object({ walletId: z.string(), txCbor: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const wallet = await assertWalletAccess(ctx, input.walletId);
      const sessionAddress = ctx.session?.user?.id ?? ctx.sessionAddress ?? "";
      const error = await auditPendingTxForProxyWallet(ctx.db, {
        wallet,
        signerAddress: sessionAddress,
        txCbor: input.txCbor,
        context: "transaction.preSignProxyAudit",
      });
      return { error };
    }),

  importTransaction: protectedProcedure
    .input(
      z.object({
        walletId: z.string(),
        txCbor: z.string().min(1),
        description: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const wallet = await assertWalletAccess(ctx, input.walletId);

      // Normalize and parse CBOR
      let txHex: string;
      try {
        txHex = normalizeHex(input.txCbor);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid CBOR hex string",
        });
      }

      // Deserialize transaction
      let parsedTx: ReturnType<typeof csl.Transaction.from_hex>;
      try {
        parsedTx = csl.Transaction.from_hex(txHex);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Failed to deserialize transaction CBOR",
        });
      }

      // Extract witness set and verify signatures
      const witnessSet = parsedTx.witness_set();
      const vkeyWitnesses = witnessSet.vkeys();

      if (!vkeyWitnesses || vkeyWitnesses.len() === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Transaction has no signatures",
        });
      }

      // Get wallet signer keyhashes
      const walletSignerKeyHashes = new Set<string>();
      wallet.signersAddresses.forEach((addr: string) => {
        try {
          const keyHash = resolvePaymentKeyHash(addr).toLowerCase();
          walletSignerKeyHashes.add(keyHash);
        } catch {
          // Skip invalid addresses
        }
      });

      // Check if any signature matches wallet signers
      let hasValidSignature = false;
      const signedAddresses: string[] = [];
      // Verify signatures against the core-cst body hash (the build serializer),
      // so multisig signatures on Conway votes are recognised. Equal to the old
      // core-csl hash for ordinary txs.
      const txHashHex = resolveTxHash(parsedTx.to_hex()).toLowerCase();
      const txHashBytes = Buffer.from(txHashHex, "hex");

      for (let i = 0; i < vkeyWitnesses.len(); i++) {
        const witness = vkeyWitnesses.get(i);
        const publicKey = witness.vkey().public_key();
        const signature = witness.signature();
        const keyHash = toHex(publicKey.hash().to_bytes()).toLowerCase();

        // Verify signature
        const isValid = publicKey.verify(txHashBytes, signature);
        if (!isValid) {
          continue; // Skip invalid signatures
        }

        // Check if keyhash matches any wallet signer
        if (walletSignerKeyHashes.has(keyHash)) {
          hasValidSignature = true;
          // Find the address that matches this keyhash
          const matchingAddress = wallet.signersAddresses.find((addr: string) => {
            try {
              return resolvePaymentKeyHash(addr).toLowerCase() === keyHash;
            } catch {
              return false;
            }
          });
          if (matchingAddress && !signedAddresses.includes(matchingAddress)) {
            signedAddresses.push(matchingAddress);
          }
        }
      }

      if (!hasValidSignature) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Transaction is not signed by any wallet signer",
        });
      }

      // Verify that the transaction uses the wallet's script
      // Get wallet script address
      const network = wallet.signersAddresses.length > 0
        ? addressToNetwork(wallet.signersAddresses[0]!)
        : 0; // Default to preprod/testnet
      
      const walletInfo = buildWallet(wallet as any, network);
      if (!walletInfo || (!walletInfo.capabilities?.address && !walletInfo.address)) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to build wallet script",
        });
      }
      
      const walletScriptAddress = walletInfo.capabilities?.address ?? walletInfo.address;
      const blockchainProvider = getProvider(network);

      // Convert transaction body to txJson format
      const txBody = parsedTx.body();
      const inputs: any[] = [];
      const outputs: any[] = [];

      // Extract inputs and try to fetch UTXO data for amount information
      const txInputs = txBody.inputs();
      if (txInputs) {

        // Fetch UTXO data for all inputs in parallel
        const inputPromises = [];
        for (let i = 0; i < txInputs.len(); i++) {
          const input = txInputs.get(i);
          const txHash = toHex(input.transaction_id().to_bytes());
          const txIndex = input.index();

          // Try to fetch UTXO data from the source transaction
          inputPromises.push(
            blockchainProvider
              .get(`/txs/${txHash}/utxos`)
              .then((txUtxos: any) => {
                // Find the specific UTXO by index
                const utxo = txUtxos.outputs?.find(
                  (out: any) => out.output_index === txIndex
                );
                if (utxo) {
                  return {
                    txHash,
                    txIndex,
                    amount: utxo.amount || [],
                    address: utxo.address || "",
                  };
                }
                return { txHash, txIndex, amount: [], address: "" };
              })
              .catch(() => {
                // If fetch fails, return without amount data
                return { txHash, txIndex, amount: [], address: "" };
              })
          );
        }

        const inputData = await Promise.all(inputPromises);
        
        // Verify that at least one input is spending from wallet's script address
        const usesWalletScript = inputData.some(
          (data) => data.address === walletScriptAddress
        );

        if (!usesWalletScript) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Transaction does not use the wallet's script address",
          });
        }
        inputs.push(
          ...inputData.map((data) => ({
            txIn: {
              txHash: data.txHash,
              txIndex: data.txIndex,
              ...(data.amount.length > 0 && { amount: data.amount }),
              ...(data.address && { address: data.address }),
            },
          }))
        );
      }

      // Extract outputs
      const txOutputs = txBody.outputs();
      if (txOutputs) {
        for (let i = 0; i < txOutputs.len(); i++) {
          const output = txOutputs.get(i);
          const address = output.address().to_bech32();
          const amount = output.amount();
          const amountList: any[] = [];

          // Extract lovelace
          const coin = amount.coin();
          if (coin !== undefined && coin !== null) {
            // Handle BigNum conversion properly - CSL BigNum may be a number or object with to_str()
            let coinStr: string;
            try {
              const coinValue = coin as unknown;
              if (typeof coinValue === "number") {
                coinStr = coinValue.toString();
              } else if (typeof coinValue === "bigint") {
                coinStr = coinValue.toString();
              } else if (coinValue && typeof coinValue === "object") {
                // Try to_str() first (CSL BigNum method)
                if ("to_str" in coinValue && typeof (coinValue as any).to_str === "function") {
                  coinStr = (coinValue as any).to_str();
                } else if ("to_string" in coinValue && typeof (coinValue as any).to_string === "function") {
                  coinStr = (coinValue as any).to_string();
                } else {
                  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- Preserve the legacy SDK value's string fallback when neither numeric conversion method exists.
                  coinStr = String(coinValue);
                }
              } else {
                coinStr = String(coinValue);
              }
              if (coinStr && coinStr !== "0" && coinStr !== "") {
                amountList.push({
                  unit: "lovelace",
                  quantity: coinStr,
                });
              }
            } catch (error) {
              console.warn("Failed to convert coin to string:", error);
            }
          }

          // Extract multiasset (native tokens)
          const multiasset = amount.multiasset();
          if (multiasset) {
            const keys = multiasset.keys();
            if (keys) {
              for (let j = 0; j < keys.len(); j++) {
                const policyId = keys.get(j);
                const assets = multiasset.get(policyId);
                if (assets) {
                  const assetNames = assets.keys();
                  if (assetNames) {
                    for (let k = 0; k < assetNames.len(); k++) {
                      const assetName = assetNames.get(k);
                      const quantity = assets.get(assetName);
                      if (quantity !== undefined && quantity !== null) {
                        const policyIdHex = toHex(policyId.to_bytes());
                        const assetNameHex = toHex(assetName.name());
                        const unit = policyIdHex + assetNameHex;
                        // Handle BigNum conversion properly
                        let quantityStr: string;
                        try {
                          const quantityValue = quantity as unknown;
                          if (typeof quantityValue === "number") {
                            quantityStr = quantityValue.toString();
                          } else if (typeof quantityValue === "bigint") {
                            quantityStr = quantityValue.toString();
                          } else if (quantityValue && typeof quantityValue === "object") {
                            // Try to_str() first (CSL BigNum method)
                            if ("to_str" in quantityValue && typeof (quantityValue as any).to_str === "function") {
                              quantityStr = (quantityValue as any).to_str();
                            } else if ("to_string" in quantityValue && typeof (quantityValue as any).to_string === "function") {
                              quantityStr = (quantityValue as any).to_string();
                            } else {
                              // eslint-disable-next-line @typescript-eslint/no-base-to-string -- Preserve the legacy SDK value's string fallback when neither numeric conversion method exists.
                              quantityStr = String(quantityValue);
                            }
                          } else {
                            quantityStr = String(quantityValue);
                          }
                          if (quantityStr && quantityStr !== "0" && quantityStr !== "") {
                            amountList.push({
                              unit: unit,
                              quantity: quantityStr,
                            });
                          }
                        } catch (error) {
                          console.warn("Failed to convert quantity to string:", error);
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          outputs.push({
            address: address,
            amount: amountList,
          });
        }
      }

      // Get change address (first output or fee payer)
      const changeAddress = outputs.length > 0 ? outputs[0]!.address : "";

      // Extract fee properly (handle BigNum)
      const fee = txBody.fee();
      let feeStr: string;
      try {
        const feeValue = fee as unknown;
        if (typeof feeValue === "number") {
          feeStr = feeValue.toString();
        } else if (typeof feeValue === "bigint") {
          feeStr = feeValue.toString();
        } else if (feeValue && typeof feeValue === "object") {
          // Try to_str() first (CSL BigNum method)
          if ("to_str" in feeValue && typeof (feeValue as any).to_str === "function") {
            feeStr = (feeValue as any).to_str();
          } else if ("to_string" in feeValue && typeof (feeValue as any).to_string === "function") {
            feeStr = (feeValue as any).to_string();
          } else {
            // eslint-disable-next-line @typescript-eslint/no-base-to-string -- Preserve the legacy SDK value's string fallback when neither numeric conversion method exists.
            feeStr = String(feeValue);
          }
        } else {
          feeStr = String(feeValue);
        }
      } catch (error) {
        console.warn("Failed to convert fee to string:", error);
        feeStr = "0";
      }

      // Extract other optional fields
      const ttl = txBody.ttl();
      const validityStartInterval = txBody.validity_start_interval();

      // Build txJson
      const txJson = {
        inputs: inputs,
        outputs: outputs,
        changeAddress: changeAddress,
        fee: feeStr,
        ...(ttl && { ttl: ttl.toString() }),
        ...(validityStartInterval && { validityStartInterval: validityStartInterval.toString() }),
      };

      // Create pending transaction
      const sessionAddress = ctx.session?.user?.id ?? ctx.sessionAddress ?? null;

      // Proxy safety: externally built transactions get the same auth-token audit
      // as everything else before co-signers can see them.
      const proxyAuditError = await auditPendingTxForProxyWallet(ctx.db, {
        wallet,
        signerAddress: sessionAddress ?? signedAddresses[0] ?? "",
        txCbor: txHex,
        context: "transaction.importTransaction",
      });
      if (proxyAuditError) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: proxyAuditError });
      }

      const created = await ctx.db.transaction.create({
        data: {
          walletId: input.walletId,
          txJson: JSON.stringify(txJson),
          txCbor: txHex,
          signedAddresses: signedAddresses,
          rejectedAddresses: [],
          state: 0,
          description: input.description || "Imported transaction",
        },
      });
      void audit(ctx.db, {
        actorAddress: sessionAddress,
        actorType: "user",
        action: "transaction.import",
        resourceType: "transaction",
        resourceId: created.id,
        ip: ctx.ip ?? null,
        outcome: "success",
        metadata: {
          walletId: input.walletId,
          existingSigners: signedAddresses.length,
        },
      });
      try {
        await enqueueSignatureRequiredNotifications(ctx.db, {
          wallet,
          resourceType: "transaction",
          resourceId: created.id,
          signedAddresses: created.signedAddresses,
          rejectedAddresses: created.rejectedAddresses,
          creatorAddress: sessionAddress,
          description: created.description,
          txJson: created.txJson,
        });
      } catch (error) {
        console.error("Failed to enqueue imported transaction notifications", error);
      }
      return created;
    }),
});
