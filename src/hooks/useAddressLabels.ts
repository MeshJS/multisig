import { useMemo } from "react";
import { api } from "@/utils/api";
import type { Wallet } from "@/types/wallet";
import useWalletContacts from "@/hooks/useWalletContacts";
import useWalletProfiles from "@/hooks/useWalletProfiles";
import { useUserStore } from "@/lib/zustand/user";
import { useSiteStore } from "@/lib/zustand/site";
import { recipientDirectory } from "@/lib/recipientDirectory";

export type RecipientDirectory = ReturnType<typeof useAddressLabels>;

export default function useAddressLabels(
  appWallet?: Wallet,
  privateLabels = true,
) {
  const account = useUserStore((s) => s.userAddress) ?? "";
  const network = useSiteStore((s) => s.network);
  const enabled = !!appWallet && !!account && privateLabels;
  const session = api.auth.getWalletSession.useQuery(
    { address: account },
    { enabled, staleTime: 30_000, retry: false },
  );
  const authorized = enabled && !!session.data?.authorized && !session.isError;
  const personal = api.personalContact.list.useQuery(
    { activeAddress: account },
    { enabled: authorized, retry: false },
  );
  const shared = useWalletContacts(appWallet?.id);
  const profiles = useWalletProfiles(appWallet, authorized);
  const mine = authorized && !personal.isError ? personal.data : undefined;
  const contacts = shared.isError ? undefined : shared.data;
  const directory = useMemo(
    () =>
      recipientDirectory(
        appWallet,
        contacts ?? [],
        mine ?? [],
        profiles,
        account,
        network,
      ),
    [appWallet, contacts, mine, profiles, account, network],
  );
  return {
    ...directory,
    account,
    network,
    profiles,
    canSave: !!mine,
    loading: session.isLoading || personal.isLoading || shared.isLoading,
    unavailable: shared.isError || personal.isError || !authorized,
    retry: () => {
      void session.refetch();
      if (authorized) void personal.refetch();
      if (appWallet && account) void shared.refetch();
    },
  };
}
