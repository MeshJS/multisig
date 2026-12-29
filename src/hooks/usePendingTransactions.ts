import { api } from "@/utils/api";
import { submissionState } from "@/lib/koios/transactions";
import { useRouter } from "next/router";
import { useEffect, useRef } from "react";


type Transaction = {
  id: string;
  state: number;
  txHash: string | null;
  signedAddresses: string[];
  rejectedAddresses: string[];
  [key: string]: unknown;
};

/**
 * Compare two transaction arrays to determine if they're actually different
 * Only considers meaningful changes (new transactions, state changes, etc.)
 */
export function areTransactionsEqual(
  oldData: Transaction[] | undefined,
  newData: Transaction[] | undefined,
): boolean {
  // Both undefined/null - same
  if (!oldData && !newData) return true;

  // One is undefined - different
  if (!oldData || !newData) return false;

  // Different lengths - different
  if (oldData.length !== newData.length) return false;

  // Create a map of transaction IDs for quick lookup
  const oldMap = new Map(oldData.map((tx) => [tx.id, tx]));
  const newMap = new Map(newData.map((tx) => [tx.id, tx]));

  // Check if all IDs match
  if (oldMap.size !== newMap.size) return false;

  // Check if any transaction has changed (state, signedAddresses, etc.)
  for (const [id, oldTx] of oldMap) {
    const newTx = newMap.get(id);
    if (!newTx) return false; // Transaction removed

    // Compare meaningful fields
    if (
      oldTx.state !== newTx.state ||
      oldTx.txHash !== newTx.txHash ||
      // The stored hash may be absent or stale on imported/replaced rows.
      // Never retain old signing bytes because the signature count is unchanged.
      oldTx.txCbor !== newTx.txCbor ||
      oldTx.txJson !== newTx.txJson ||
      oldTx.description !== newTx.description ||
      JSON.stringify(oldTx.signedAddresses) !==
        JSON.stringify(newTx.signedAddresses) ||
      JSON.stringify(oldTx.rejectedAddresses) !==
        JSON.stringify(newTx.rejectedAddresses)
    ) {
      return false; // Transaction changed
    }
  }

  return true; // All transactions are the same
}

export default function usePendingTransactions({
  walletId,
}: {
  walletId?: string | undefined;
} = {}) {
  const router = useRouter();
  const _walletId = walletId
    ? walletId
    : (router.query.wallet as string | undefined);

  const { data: transactions, isLoading } =
    api.transaction.getPendingTransactions.useQuery(
      { walletId: _walletId! },
      {
        enabled: _walletId !== undefined,
        staleTime: 30 * 1000, // 30 seconds (frequently changing)
        gcTime: 2 * 60 * 1000, // 2 minutes
        // Keep checking uncertain submissions while this page is in focus.
        refetchInterval: (query) => {
          if (query.state.data?.some((tx) => submissionState(tx.txJson).status === "unknown")) {
            return 15_000;
          }
          // Only refetch if data is stale (older than staleTime)
          const dataAge = Date.now() - (query.state.dataUpdatedAt || 0);
          if (dataAge < 30 * 1000) {
            return false; // Data is fresh, don't refetch
          }
          // Refetch every 10s if data is stale
          return 10 * 1000;
        },
        refetchIntervalInBackground: false, // Don't refetch in background
        // Use structural sharing to prevent unnecessary re-renders
        structuralSharing: (oldData, newData) => {
          // If data is actually the same, return old data to prevent re-render
          if (
            areTransactionsEqual(
              oldData as Transaction[] | undefined,
              newData as Transaction[] | undefined,
            )
          ) {
            return oldData;
          }
          return newData;
        },
      },
    );

  const utils = api.useUtils();
  const waitingWallet = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!transactions || !_walletId) return;
    if (transactions.some((tx) => submissionState(tx.txJson).status === "unknown")) {
      waitingWallet.current = _walletId;
    } else if (waitingWallet.current === _walletId) {
      waitingWallet.current = undefined;
      void utils.transaction.getAllTransactions.invalidate({ walletId: _walletId });
    }
  }, [transactions, _walletId, utils]);

  return { transactions, isLoading };
}
