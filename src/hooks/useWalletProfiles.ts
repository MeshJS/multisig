import { useMemo } from "react";
import { useUserStore } from "@/lib/zustand/user";
import { api, type RouterOutputs } from "@/utils/api";
import type { Wallet } from "@/types/wallet";

export type WalletProfiles = RouterOutputs["profile"]["forWallet"];

// One account-scoped query for the entire wallet, including when several
// pending cards are visible. The server enforces membership and sharing.
export default function useWalletProfiles(wallet?: Wallet, enabled = true) {
  const activeAddress = useUserStore((state) => state.userAddress);
  const { data, isError } = api.profile.forWallet.useQuery(
    { activeAddress: activeAddress ?? "", walletId: wallet?.id ?? "" },
    { enabled: enabled && !!activeAddress && !!wallet?.id, retry: false },
  );
  return useMemo(() => {
    if (!enabled || !wallet || !activeAddress || isError || !data)
      return undefined;
    const accepted = new Set(wallet.verified);
    const profiles: WalletProfiles = {};
    for (const address of wallet.signersAddresses) {
      const profile = data[address];
      if (
        accepted.has(address) &&
        profile &&
        (profile.displayName || profile.avatarCid || profile.bio)
      )
        profiles[address] = profile;
    }
    return profiles;
  }, [activeAddress, data, enabled, isError, wallet]);
}
