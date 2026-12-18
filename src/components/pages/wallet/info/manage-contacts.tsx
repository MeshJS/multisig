import CardUI from "@/components/ui/card-content";
import { ContactList } from "@/components/pages/contacts/ContactList";
import { type Wallet } from "@/types/wallet";
import { useUserStore } from "@/lib/zustand/user";

export function ManageContacts({ appWallet }: { appWallet: Wallet }) {
  const activeAddress = useUserStore((state) => state.userAddress);
  if (!activeAddress) return null;
  return (
    <CardUI
      title="Manage Contacts"
      description="Owners and signers of this wallet can see and edit these contacts."
    >
      <ContactList
        key={`${activeAddress}:${appWallet.id}`}
        activeAddress={activeAddress}
        wallet={appWallet}
      />
    </CardUI>
  );
}

