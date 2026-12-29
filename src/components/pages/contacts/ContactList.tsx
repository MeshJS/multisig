import { useState } from "react";
import {
  Copy,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  UsersRound,
} from "lucide-react";
import { UserAvatar } from "@/components/common/UserProfile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/hooks/use-toast";
import { api } from "@/utils/api";
import { ContactDialog, type ContactAction } from "./ContactDialog";
import { SendDialog } from "./SendDialog";
import type { WalletBook } from "./WalletPicker";

// The parent keys the list by account and book so navigation discards drafts.
export function ContactList({
  activeAddress,
  wallet,
  wallets = [],
}: {
  activeAddress: string;
  wallet?: WalletBook;
  wallets?: WalletBook[];
}) {
  const [sending, setSending] = useState<string>();
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<ContactAction>();
  const utils = api.useUtils();
  const personal = api.personalContact.list.useQuery(
    { activeAddress },
    { enabled: !wallet, retry: false },
  );
  const shared = api.contact.getAll.useQuery(
    { activeAddress, walletId: wallet?.id ?? "" },
    { enabled: !!wallet, retry: false },
  );
  const query = wallet ? shared : personal;
  async function copyAddress(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      toast({ title: "Address copied" });
    } catch {
      toast({
        title: "Select the address to copy it manually",
        variant: "destructive",
      });
    }
  }
  if (query.isError) {
    const code = query.error.data?.code;
    const lostAccess = wallet && (code === "FORBIDDEN" || code === "NOT_FOUND");
    return (
      <div role="alert" className="space-y-3">
        <p>
          {lostAccess
            ? "This wallet is unavailable or you no longer have access."
            : "Could not load contacts. Check your wallet connection and try again."}
        </p>
        <Button
          variant="outline"
          onClick={() => {
            void utils.auth.getWalletSession.invalidate({
              address: activeAddress,
            });
            if (wallet)
              void utils.contact.listWallets.invalidate({ activeAddress });
            void query.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (!query.data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading contacts…
      </p>
    );
  const contacts = query.data;
  const recipient = contacts.find((c) => c.id === sending);
  const needle = search.trim().toLowerCase();
  const rows = contacts.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      item.address.toLowerCase().includes(needle),
  );
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-0 flex-[1_1_13rem]">
          <Search
            aria-hidden="true"
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            className="pl-9"
            aria-label="Search by name or address"
            placeholder="Search by name or address"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button className="gap-2" onClick={() => setAction({ mode: "add" })}>
          <Plus className="h-4 w-4" />
          Add contact
        </Button>
      </div>
      <div role="status" className="text-sm text-muted-foreground">
        {!contacts.length
          ? "No contacts yet"
          : !rows.length
            ? "No matching contacts"
            : (needle ? rows.length + " of " : "") +
              contacts.length +
              (contacts.length === 1 ? " contact" : " contacts")}
        {needle && !rows.length && (
          <Button variant="link" size="sm" onClick={() => setSearch("")}>
            Clear search
          </Button>
        )}
      </div>
      <ul className="divide-y">
        {rows.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-start gap-x-3 gap-y-2 py-4 first:pt-0 last:pb-0"
          >
            <UserAvatar displayName={item.name} />
            <div className="min-w-0 flex-[1_1_11rem] space-y-1">
              <p dir="auto" className="font-semibold [overflow-wrap:anywhere]">
                {item.name}
              </p>
              <p className="select-all break-all font-mono text-xs leading-relaxed text-muted-foreground">
                {item.address}
              </p>
              {item.description && (
                <p
                  dir="auto"
                  className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]"
                >
                  {item.description}
                </p>
              )}
            </div>
            <div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => setSending(item.id)}
              >
                <Send className="h-4 w-4" /> Send
              </Button>
              {!wallet && wallets.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={() => setAction({ mode: "copy", contact: item })}
                >
                  <UsersRound className="h-4 w-4" />
                  Copy to wallet
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                title="Copy address"
                aria-label={"Copy address for " + item.name}
                onClick={() => void copyAddress(item.address)}
              >
                <Copy className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                title="Edit contact"
                aria-label={"Edit " + item.name}
                onClick={() => setAction({ mode: "edit", contact: item })}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                title="Delete contact"
                aria-label={"Delete " + item.name}
                className="text-destructive"
                onClick={() => setAction({ mode: "delete", contact: item })}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {recipient && (
        <SendDialog
          key={recipient.address}
          activeAddress={activeAddress}
          wallet={wallet}
          contact={recipient}
          onClose={() => setSending(undefined)}
        />
      )}
      {action && (
        <ContactDialog
          activeAddress={activeAddress}
          action={action}
          wallet={wallet}
          wallets={wallets}
          onClose={() => setAction(undefined)}
          onSaved={() => {
            setAction(undefined);
            if (action.mode !== "copy") setSearch("");
          }}
        />
      )}
    </div>
  );
}
