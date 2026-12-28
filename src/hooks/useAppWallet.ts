import { useMemo } from "react";
import { useUserStore } from "@/lib/zustand/user";
import { api } from "@/utils/api";
import { buildWallet } from "@/utils/common";
import { usesPaymentAddress } from "@/utils/walletAddressMode";
import { useSiteStore } from "@/lib/zustand/site";
import { useRouter } from "next/router";
import { type DbWalletWithLegacy } from "@/types/wallet";

export default function useAppWallet() {
  const router = useRouter();
  const walletId = router.query.wallet as string;

  const network = useSiteStore((state) => state.network);
  const userAddress = useUserStore((state) => state.userAddress);

  const { data: wallet, isLoading } = api.wallet.getWallet.useQuery(
    { address: userAddress!, walletId: walletId },
    {
      enabled: walletId !== undefined && userAddress !== undefined,
      refetchInterval: ({ state }) =>
        state.data && usesPaymentAddress(state.data) ? 60_000 : false,
    },
  );

  const appWallet = useMemo(() => {
    if (!wallet) return undefined;
    return buildWallet(wallet as DbWalletWithLegacy, network);
  }, [wallet, network]);

  return { appWallet, isLoading };
}
