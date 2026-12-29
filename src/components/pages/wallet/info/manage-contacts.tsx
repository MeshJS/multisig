import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import CardUI from "@/components/ui/card-content";
import { Button } from "@/components/ui/button";
import { ContactDialog } from "@/components/pages/contacts/ContactDialog";
import { UserAvatar } from "@/components/common/UserProfile";
import useWalletContacts from "@/hooks/useWalletContacts";
import { type Wallet } from "@/types/wallet";
import { useUserStore } from "@/lib/zustand/user";
import { getFirstAndLast } from "@/utils/strings";

export function ManageContacts({ appWallet }: { appWallet: Wallet }) {
  const activeAddress = useUserStore((state) => state.userAddress);
  if (!activeAddress) return null;
  return (
    <ContactSummary
      key={activeAddress + ":" + appWallet.id}
      activeAddress={activeAddress}
      wallet={appWallet}
    />
  );
}

function ContactSummary({
  activeAddress,
  wallet,
}: {
  activeAddress: string;
  wallet: Wallet;
}) {
  const [adding, setAdding] = useState(false);
  const query = useWalletContacts(wallet.id);
  const contacts = query.isError ? undefined : query.data;
  const close = () => setAdding(false);
  return (
    <CardUI
      title="Contacts"
      headerDom={
        <Button
          size="sm"
          className="gap-1.5"
          disabled={!contacts}
          onClick={() => setAdding(true)}
        >
          <Plus className="h-4 w-4" />
          Add contact
        </Button>
      }
    >
      {query.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          Unable to load contacts.
          <Button
            variant="outline"
            size="sm"
            onClick={() => void query.refetch()}
          >
            Retry
          </Button>
        </div>
      ) : !contacts ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading contacts…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {contacts.length
                ? contacts.length +
                  (contacts.length === 1
                    ? " shared contact"
                    : " shared contacts")
                : "No contacts yet"}
            </span>
            <Link
              href={{
                pathname: "/contacts",
                query: { tab: "wallet", walletId: wallet.id },
              }}
              className="inline-flex items-center gap-1 font-medium hover:underline"
            >
              View all contacts <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          {contacts.length > 0 && (
            <ul className="mt-2 grid gap-3 border-t pt-4 lg:grid-cols-3">
              {contacts.slice(0, 3).map((contact) => (
                <li
                  key={contact.id}
                  className="flex min-w-0 items-center gap-3"
                >
                  <UserAvatar displayName={contact.name} />
                  <div className="min-w-0">
                    <p
                      dir="auto"
                      title={contact.name}
                      className="truncate text-sm font-medium"
                    >
                      {contact.name}
                    </p>
                    <p
                      title={contact.address}
                      className="truncate font-mono text-xs text-muted-foreground"
                    >
                      {getFirstAndLast(contact.address, 10, 6)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {adding && (
            <ContactDialog
              activeAddress={activeAddress}
              wallet={wallet}
              wallets={[]}
              action={{ mode: "add" }}
              onClose={close}
              onSaved={close}
            />
          )}
        </>
      )}
    </CardUI>
  );
}
