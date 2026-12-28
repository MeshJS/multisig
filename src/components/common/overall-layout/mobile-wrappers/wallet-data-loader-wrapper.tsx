import { RefreshCw } from "lucide-react";
import useAppWallet from "@/hooks/useAppWallet";
import useMultisigWallet from "@/hooks/useMultisigWallet";
import { useEffect, useState } from "react";
import { getProvider, walletAmounts } from "@/utils/get-provider";
import { useWalletsStore } from "@/lib/zustand/wallets";
import { api } from "@/utils/api";
import { type OnChainTransaction } from "@/types/transaction";
import { useSiteStore } from "@/lib/zustand/site";
import { type Asset } from "@meshsdk/core";
import { getDRepIds } from "@meshsdk/core-cst";
import { type DrepInfo } from "@/types/governance";
import { Button } from "@/components/ui/button";
import { useProxyActions } from "@/lib/zustand/proxy";
// WalletAuthModal is now handled in layout.tsx to avoid duplicate prompts
import { useUserStore } from "@/lib/zustand/user";
import { mapWithConcurrency } from "@/utils/concurrency";
import { createChainThrottle } from "@/utils/chain-throttle";
import {
  type RefreshContext,
  walletRefreshCoordinator,
} from "@/lib/wallet-refresh";

type ChainThrottle = ReturnType<typeof createChainThrottle>;
type WalletAssetInfo = {
  metadata?: {
    name?: string;
    decimals?: number;
    logo?: string;
    ticker?: string;
  } | null;
  onchain_metadata?: { name?: string; image?: string } | null;
  policyId?: string;
  policy_id?: string;
};

const HISTORY_PAGE_SIZE = 100;
const ASSET_CONCURRENCY = 4;

interface WalletDataLoaderWrapperProps {
  mode: "button" | "menu-item";
  onAction?: () => void;
}

export default function WalletDataLoaderWrapper({ 
  mode, 
  onAction 
}: WalletDataLoaderWrapperProps) {
  const { appWallet } = useAppWallet();
  const { multisigWallet } = useMultisigWallet();
  const [loading, setLoading] = useState<boolean>(false);

  const ctx = api.useUtils();
  const network = useSiteStore((state) => state.network);
  const setRandomState = useSiteStore((state) => state.setRandomState);

  const walletsUtxos = useWalletsStore((state) => state.walletsUtxos);
  const setWalletsUtxos = useWalletsStore((state) => state.setWalletsUtxos);

  const setWalletTransactions = useWalletsStore(
    (state) => state.setWalletTransactions,
  );

  const walletLastUpdated = useWalletsStore((state) => state.walletLastUpdated);
  const setWalletLastUpdated = useWalletsStore(
    (state) => state.setWalletLastUpdated,
  );

  const setWalletAssets = useWalletsStore((state) => state.setWalletAssets);
  const setWalletAssetMetadata = useWalletsStore(
    (state) => state.setWalletAssetMetadata,
  );
  const { fetchAllProxyData, setProxies } = useProxyActions();

  const setDrepInfo = useWalletsStore((state) => state.setDrepInfo);

  const userAddress = useUserStore((state) => state.userAddress);

  // Session check is now handled in layout.tsx to avoid duplicate modals
  // Removed walletSessionQuery from here to prevent duplicate authorization prompts

  async function getTransactionsOnChain(refresh: RefreshContext) {
    try {
      if (appWallet) {
        const maxPage = 4;
        const _transactions: OnChainTransaction[] = [];
        const blockchainProvider = getProvider(network);

        // Koios returns the transaction summaries and their batched details together.
        for (let page = 1; page <= maxPage; page++) {
          if (refresh.isStale()) return;
          const rows = await blockchainProvider.fetchHistory(appWallet.address, page);
          if (refresh.isStale()) return;
          for (const { tx, utxos } of rows) {
            _transactions.push({ hash: tx.tx_hash, tx, inputs: utxos.inputs, outputs: utxos.outputs });
          }
          if (rows.length < HISTORY_PAGE_SIZE) break;
        }

        if (_transactions.length > 0) {
          setWalletTransactions(appWallet?.id, _transactions);
        } else {
          setWalletTransactions(appWallet?.id, []);
        }
        setWalletLastUpdated(appWallet?.id, Date.now());
      }
    } catch (error) {
      if (appWallet && !refresh.isStale()) {
        setWalletTransactions(appWallet?.id, []);
        setWalletLastUpdated(appWallet?.id, Date.now());
      }
    }
  }

  async function getWalletAssets(
    throttle: ChainThrottle,
    refresh: RefreshContext,
  ) {
    try {
      const blockchainProvider = getProvider(network);
      if (!appWallet) return;
      setWalletsUtxos(appWallet.id, []);
      // Use one live snapshot for both coin selection and the amount list.
      const utxos = await blockchainProvider.fetchAddressUTxOs(appWallet.address);
      if (refresh.isStale()) return;
      setWalletsUtxos(appWallet.id, utxos);
      const walletAssets: Asset[] = walletAmounts(utxos);
      if (walletAssets.length) {
        // Metadata per native asset, fetched concurrently instead of serially.
        const tokens = walletAssets.filter(
          (asset) => asset.unit !== "lovelace",
        );
        // A failed metadata lookup falls back to the unit, like a token with
        // no registered metadata, rather than dropping every asset.
        const infos = await mapWithConcurrency(
          tokens,
          ASSET_CONCURRENCY,
          (asset) =>
            refresh.isStale()
              ? Promise.resolve(null)
              : throttle
                  .get<WalletAssetInfo>(blockchainProvider, `/assets/${asset.unit}`)
                  .catch(() => null),
        );
        // `walletAssets` is not keyed by wallet: written now, it would show
        // the previous wallet's assets on the one the user switched to. The
        // metadata is keyed by unit, but lookups skipped above would replace
        // known names with the bare unit.
        if (refresh.isStale()) return;
        for (const [index, asset] of tokens.entries()) {
          const assetInfo = infos[index];
          setWalletAssetMetadata(
            asset.unit,
            assetInfo?.metadata?.name ||
              assetInfo?.onchain_metadata?.name ||
              assetInfo?.policyId ||
              asset.unit,
            assetInfo?.metadata?.decimals || 0,
            assetInfo?.metadata?.logo ||
              assetInfo?.onchain_metadata?.image ||
              "",
            assetInfo?.metadata?.ticker ||
              assetInfo?.metadata?.name ||
              assetInfo?.onchain_metadata?.name ||
              assetInfo?.policyId ||
              asset.unit,
            assetInfo?.policy_id || "",
          );
        }
        setWalletAssets(walletAssets);
      } else {
        setWalletAssets([]);
      }
    } catch (error) {
      if (refresh.isStale()) return;
      setWalletAssets([]);
      setWalletAssetMetadata("", "", 0, "", "", "");
    }
  }

  function dRepIds() {
    // Use multisig wallet DRep ID if available (it handles no DRep keys by using payment script),
    // otherwise fallback to appWallet (for legacy wallets without multisigWallet)
    const dRepId = multisigWallet ? multisigWallet.getDRepId() : appWallet?.dRepId;
    if (!dRepId) return null;
    return getDRepIds(dRepId);
  }

  async function getDRepInfo(refresh: RefreshContext) {
    try {
      const drepids = dRepIds();
      if (!drepids) {
        if (!refresh.isStale()) setDrepInfo(undefined);
        return;
      }

      const blockchainProvider = getProvider(network);
      const drepInfo: DrepInfo = await blockchainProvider.get(
        `/governance/dreps/${drepids.cip105}`,
      );
      if (!drepInfo) throw new Error(`No dRep for ID ${drepids.cip105} found.`);
      // `drepInfo` is not keyed by wallet either; see getWalletAssets.
      if (refresh.isStale()) return;
      setDrepInfo(drepInfo);
    } catch (err: any) {
      // DRep not found (404) is expected if DRep hasn't been registered yet
      // This is normal behavior - the DRep ID exists but isn't registered on-chain
      const is404 = err?.status === 404 || err?.response?.status === 404 || err?.data?.status_code === 404;
      if (!is404) {
        console.error(`Error fetching DRep info:`, err);
      }
      if (refresh.isStale()) return;
      setDrepInfo(undefined);
    }
  }

  async function fetchProxyData() {
    if (appWallet?.id && appWallet?.scriptCbor) {     
      try {
        // Get proxies from API
        const proxies = await ctx.proxy.getProxiesByUserOrWallet.fetch({
          walletId: appWallet.id,
        });

        // First, add proxies to the store
        setProxies(appWallet.id, proxies);

        // Fetch all proxy data in parallel using the new batch function
        if (proxies.length > 0) {
          await fetchAllProxyData(
            appWallet.id, 
            proxies, 
            appWallet.scriptCbor, 
            network.toString(),
            false // Use cache to avoid duplicate requests
          );
        }
      } catch (error) {
        console.error("WalletDataLoaderWrapper: Error fetching proxy data:", error);
      }
    }
  }

  /** Load one wallet's chain data into the store. */
  async function loadWallet(refresh: RefreshContext) {
    // Load independent sources in parallel.
    // Preserve the existing per-refresh asset metadata request budget.
    const throttle = createChainThrottle({ minIntervalMs: 200 });
    await Promise.allSettled([
      getTransactionsOnChain(refresh),
      getWalletAssets(throttle, refresh),
      getDRepInfo(refresh),
      fetchProxyData(),
    ]);
  }

  async function refreshWallet() {
    setLoading(true);
    try {
      // Shared across both mounted controls: a refresh already running for
      // this wallet is joined, not repeated (see src/lib/wallet-refresh.ts).
      // With no wallet open there is no chain data to load, only queries.
      if (refreshKey) {
        await walletRefreshCoordinator.run(refreshKey, loadWallet);
      }
      void ctx.transaction.getPendingTransactions.invalidate();
      if (appWallet?.capabilities?.originalAddress)
        void ctx.transaction.originalFunds.invalidate({ walletId: appWallet.id });
      void ctx.transaction.getAllTransactions.invalidate();
      // Also refresh proxy data
      void ctx.proxy.getProxiesByUserOrWallet.invalidate();
      setRandomState();
    } finally {
      setLoading(false);
    }

    // Call the optional callback after action completes
    if (onAction) {
      onAction();
    }
  }

  // A staking upgrade changes the receiving address on the same wallet.
  const refreshKey = appWallet && appWallet.id + ":" + appWallet.address;
  useEffect(() => {
    if (!refreshKey) return;
    // Load on a wallet switch, not on every mount: the mobile menu's copy of
    // this control mounts each time the menu opens. If a refresh is already
    // running, join it so this copy's spinner reflects it.
    if (
      walletRefreshCoordinator.showWallet(refreshKey) ||
      walletRefreshCoordinator.isRunning(refreshKey)
    ) {
      void refreshWallet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // Session check and authorization modal are now handled in layout.tsx
  // This prevents duplicate authorization prompts

  if (mode === "button") {
    return (
      <>
        <Button
          variant="secondary"
          size="icon"
          className="rounded-full"
          onClick={() => refreshWallet()}
          disabled={loading}
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </Button>
        {/* Authorization modal is handled in layout.tsx to avoid duplicate prompts */}
      </>
    );
  }

  // Menu item mode
  return (
    <>
      <div
        className="flex items-center gap-2 cursor-pointer"
        onClick={() => refreshWallet()}
      >
        <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        <span>Refresh Wallet</span>
      </div>
      {/* Authorization modal is handled in layout.tsx to avoid duplicate prompts */}
    </>
  );
}
