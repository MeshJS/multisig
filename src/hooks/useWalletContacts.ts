import { useUserStore } from "@/lib/zustand/user";
import { api } from "@/utils/api";

export default function useWalletContacts(walletId?: string, enabled = true) {
  const activeAddress = useUserStore((state) => state.userAddress);
  return api.contact.getAll.useQuery(
    { walletId: walletId ?? "", activeAddress },
    { enabled: enabled && !!walletId && !!activeAddress },
  );
}
