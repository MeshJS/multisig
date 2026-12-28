import { api } from "@/utils/api";
import { useToast } from "./use-toast";
import { useCallback } from "react";
import { useSiteStore } from "@/lib/zustand/site";
import useAppWallet from "./useAppWallet";
import { type MeshTxBuilder } from "@meshsdk/core";
import useActiveWallet from "./useActiveWallet";
import {
  filterWitnessesToScripts,
  mergeSignerWitnesses,
  shouldSubmitMultisigTx,
  submitTxWithScriptRecovery,
} from "@/utils/txSignUtils";
import {
  completeTxWithFreshCostModels,
  verifyBuildEpoch,
} from "@/lib/completeTxWithFreshCostModels";
import { applyMetadataMessage } from "@/lib/tx-draft/metadata";
import { getBrowserKoiosSubmitter } from "@/lib/koios/provider";
import type { DraftBuildResult } from "@/lib/tx-draft/build-draft-tx";
import {
  hasVerifiedPaymentWitness,
  transactionReadiness,
} from "@/utils/transactionReadiness";
import { runPreSignProxyAudit } from "@/utils/preSignProxyAudit";

export default function useTransaction() {
  const ctx = api.useUtils();
  const { toast } = useToast();
  const { activeWallet, userAddress } = useActiveWallet();
  const setLoading = useSiteStore((state) => state.setLoading);
  const network = useSiteStore((state) => state.network);
  const { appWallet } = useAppWallet();

  const { mutateAsync: createTransaction } =
    api.transaction.createTransaction.useMutation({
      onMutate: async (newTransaction) => {
        // Cancel any outgoing refetches
        await ctx.transaction.getPendingTransactions.cancel({
          walletId: newTransaction.walletId,
        });
        await ctx.transaction.getAllTransactions.cancel({
          walletId: newTransaction.walletId,
        });

        // Snapshot the previous value
        const previousPending = ctx.transaction.getPendingTransactions.getData({
          walletId: newTransaction.walletId,
        });
        const previousAll = ctx.transaction.getAllTransactions.getData({
          walletId: newTransaction.walletId,
        });

        // Optimistically update pending transactions
        ctx.transaction.getPendingTransactions.setData(
          { walletId: newTransaction.walletId },
          (old) => {
            if (!old) return old;
            // A replace atomically deletes the edited pending tx server-side.
            const withoutReplaced = newTransaction.replaces
              ? old.filter(
                  (tx) => tx.id !== newTransaction.replaces!.transactionId,
                )
              : old;
            const optimisticTx = {
              id: `temp-${Date.now()}`,
              walletId: newTransaction.walletId,
              txJson: newTransaction.txJson,
              signedAddresses: newTransaction.signedAddresses,
              txCbor: newTransaction.txCbor,
              state: newTransaction.state,
              description: newTransaction.description ?? null,
              txHash: newTransaction.txHash ?? null,
              rejectedAddresses: [] as string[],
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            return [optimisticTx, ...withoutReplaced];
          },
        );

        return { previousPending, previousAll };
      },
      onError: (err, newTransaction, context) => {
        // Rollback on error
        if (context?.previousPending) {
          ctx.transaction.getPendingTransactions.setData(
            { walletId: newTransaction.walletId },
            context.previousPending,
          );
        }
        if (context?.previousAll) {
          ctx.transaction.getAllTransactions.setData(
            { walletId: newTransaction.walletId },
            context.previousAll,
          );
        }
        console.error("createTransaction", err);
      },
      onSuccess: async (data, variables) => {
        // Invalidate to refetch with real data
        void ctx.transaction.getPendingTransactions.invalidate({
          walletId: variables.walletId,
        });
        void ctx.transaction.getAllTransactions.invalidate({
          walletId: variables.walletId,
        });
      },
    });

  const newTransaction = useCallback(
    async (data: {
      txBuilder: MeshTxBuilder;
      description?: string;
      toastMessage?: string;
      metadataValue?: {
        label: string;
        value: string;
      };
      /** Atomically replaces this pending transaction (edit-in-builder flow). */
      replaces?: {
        transactionId: string;
        knownSignedCount: number;
      };
      /**
       * Extra keys merged into the stored txJson next to the builder body —
       * e.g. a `proxyBot` block describing proxy votes whose proposal ids
       * live only in a Plutus redeemer, so server-side scans (deadline
       * reminders, email context) can still see what the tx votes on.
       */
      txJsonExtras?:
        | Record<string, unknown>
        | ((
            body: MeshTxBuilder["meshTxBuilderBody"],
          ) => Record<string, unknown>);
      /** Review the finalized transaction before asking the wallet to sign it. */
      beforeSign?: (unsignedTx: string) => Promise<boolean>;
      /** Already evaluated/reviewable bytes; never complete or mutate them again. */
      completed?: Pick<DraftBuildResult, "unsignedTx" | "body">;
      isCurrent?: () => boolean;
    }) => {
      if (!appWallet) throw new Error("No wallet");
      if (!userAddress) throw new Error("No user address");
      const assertCurrent = () => {
        if (data.isCurrent && !data.isCurrent())
          throw new Error(
            "Transaction superseded by a draft or account change. Rebuild and review it again.",
          );
      };
      assertCurrent();
      if (data.completed && data.metadataValue)
        throw new Error(
          "Metadata must be applied before completing and reviewing the transaction.",
        );

      if (data.metadataValue) {
        applyMetadataMessage(
          data.txBuilder,
          data.metadataValue.label,
          data.metadataValue.value,
        );
      }

      const unsignedTx =
        data.completed?.unsignedTx ??
        (await completeTxWithFreshCostModels(data.txBuilder, network));
      const body = data.completed?.body ?? data.txBuilder.meshTxBuilderBody;
      assertCurrent();
      const extras =
        typeof data.txJsonExtras === "function"
          ? data.txJsonExtras(body)
          : data.txJsonExtras;

      if (!activeWallet) {
        throw new Error("No wallet available for signing transaction");
      }

      // Proxy safety: refuse before the wallet signs. For a 1-of-N wallet the
      // proposer broadcasts immediately, so this is the only point where an
      // auth-token leak or a premature burn can still be stopped.
      const preSign = await runPreSignProxyAudit({
        fetchAudit: (input) => ctx.transaction.preSignProxyAudit.fetch(input),
        walletId: appWallet.id,
        txCbor: unsignedTx,
      });
      if (!preSign.ok) {
        setLoading(false);
        toast({
          title: "Transaction refused",
          description: preSign.message,
          duration: 10000,
          variant: "destructive",
        });
        return;
      }

      // The audit is asynchronous; an account/draft switch while it runs must
      // not open a signing prompt for bytes whose review has been invalidated.
      assertCurrent();
      await verifyBuildEpoch(data.txBuilder);
      assertCurrent();
      // Review (including its final chain refresh) follows the asynchronous audit
      // so no audit delay separates the freshness check from the wallet prompt.
      if (data.beforeSign && !(await data.beforeSign(unsignedTx))) return false;
      assertCurrent();
      const signerWitnessPayload = await activeWallet.signTx(unsignedTx, true);
      assertCurrent();
      const mergeResult = mergeSignerWitnesses(
        unsignedTx,
        signerWitnessPayload,
      );
      if (mergeResult.invalidVkeyPubKeysHex.length > 0) {
        setLoading(false);
        console.error(
          "Wallet returned witness that does not verify against tx body hash",
          { invalidVkeyPubKeysHex: mergeResult.invalidVkeyPubKeysHex },
        );
        toast({
          title: "Signature mismatch",
          description:
            "Your wallet's signature doesn't match this transaction's body. The Cardano SDK and your wallet disagree on CBOR encoding. Try a different wallet, or report this with the failing pubkey (see browser console).",
          duration: 10000,
          variant: "destructive",
        });
        return;
      }
      let signedTx = filterWitnessesToScripts(mergeResult.txHex);
      if (!hasVerifiedPaymentWitness(signedTx, userAddress)) {
        throw new Error(
          "The wallet did not sign with your authorized payment key. Reconnect the correct account and retry.",
        );
      }

      const signedAddresses = [];
      signedAddresses.push(userAddress);

      let txHash = undefined;

      //Todo refactor to as util with Signable.

      const blockchainProvider = getBrowserKoiosSubmitter(network);
      const authorized = shouldSubmitMultisigTx(appWallet, signedAddresses.length);
      const readiness = await transactionReadiness(
        signedTx,
        authorized,
        blockchainProvider,
        network,
        appWallet,
      );
      const submitTx = readiness.ready;
      assertCurrent();

      if (submitTx) {
        const submitResult = await submitTxWithScriptRecovery({
          txHex: signedTx,
          submitter: blockchainProvider,
          appWallet,
          network,
        });
        txHash = submitResult.txHash;
        signedTx = submitResult.txHex;
      }

      await createTransaction({
        walletId: appWallet.id,
        txJson: JSON.stringify(extras ? { ...body, ...extras } : body),
        txCbor: signedTx,
        signedAddresses: signedAddresses,
        state: submitTx ? 1 : 0,
        description: data.description,
        txHash: txHash,
        replaces: data.replaces,
      });

      setLoading(false);

      toast({
        title: "Transaction Created",
        description: (authorized && readiness.nativeIssue)
          ? `Saved as pending. ${readiness.nativeIssue}`
          : data.toastMessage ?? "Your transaction has been created",
        duration: 10000,
      });
    },
    [
      appWallet,
      userAddress,
      activeWallet,
      createTransaction,
      setLoading,
      toast,
      network,
      ctx,
    ],
  );

  return { newTransaction };
}
