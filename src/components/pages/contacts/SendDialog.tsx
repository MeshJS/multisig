import { useState } from "react";
import { useRouter } from "next/router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { WalletPicker, walletLabel, type WalletBook } from "./WalletPicker";
import { api } from "@/utils/api";
import { useSiteStore } from "@/lib/zustand/site";
import { useTxBuilderStore } from "@/lib/zustand/tx-builder";
import {
  cancelRecipient,
  stageRecipient,
  draftAction,
} from "@/lib/contactDraft";
import { paymentProblem, isScriptPayment } from "@/lib/recipientDirectory";

export function SendDialog({
  activeAddress,
  contact,
  wallet,
  onClose,
}: {
  activeAddress: string;
  contact: { address: string; name: string };
  wallet?: WalletBook;
  onClose: () => void;
}) {
  const router = useRouter();
  const network = useSiteStore((s) => s.network);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [snapshot] = useState(() => useTxBuilderStore.getState());
  const problem = paymentProblem(contact.address, activeAddress, network);
  // Only signers can load the builder. An owner-only book is still editable.
  const query = api.wallet.getUserWallets.useQuery(
    { address: activeAddress },
    { enabled: !problem, retry: false },
  );
  const eligible = (query.data ?? []).filter(
    (w) =>
      !w.isArchived &&
      w.signersAddresses.includes(activeAddress) &&
      (!wallet || w.id === wallet.id),
  );
  const id =
    wallet?.id || chosen || (eligible.length === 1 ? eligible[0]?.id : "");
  const target = eligible.find((w) => w.id === id);
  const action = target && draftAction(snapshot, target.id);
  const current = useTxBuilderStore((s) => s.draft);
  const changed = current !== snapshot.draft;

  async function confirm() {
    if (!target || busy || problem || query.isError || changed) return;
    setError("");
    setBusy(true);
    const path = "/wallets/" + encodeURIComponent(target.id) + "/build";
    // Dispose even if navigation fails, or the user leaves before the wallet loads.
    let started = false;
    const onStart = (url: string) => {
      if (started || url !== path) cancelRecipient(intent);
      started = true;
    };
    const intent = stageRecipient(
      { walletId: target.id, account: activeAddress, network },
      contact.address,
      snapshot,
      () => {
        router.events.off("routeChangeStart", onStart);
      },
    );
    router.events.on("routeChangeStart", onStart);
    try {
      if (await router.push(path)) return;
    } catch {
      /* Keep the dialog open for retry. */
    }
    cancelRecipient(intent);
    setError("Could not open the builder. Please try again.");
    setBusy(false);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="grid-cols-1">
        <DialogHeader className="pr-4 text-left">
          <DialogTitle>Send to contact</DialogTitle>
          <DialogDescription>
            Check the recipient and funding wallet. You’ll enter the amount in
            the builder.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-1 rounded-lg bg-muted p-3">
          <p dir="auto" className="font-semibold [overflow-wrap:anywhere]">
            {contact.name}
          </p>
          <p className="break-all font-mono text-xs">{contact.address}</p>
          {isScriptPayment(contact.address) && (
            <p className="text-sm">
              Script address. Check the required datum before paying.
            </p>
          )}
        </div>
        {problem ? (
          <p role="alert">{problem}</p>
        ) : query.isError ? (
          <div role="alert">
            Could not load funding wallets.{" "}
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </div>
        ) : query.isFetching ? (
          <p role="status">Checking funding wallets…</p>
        ) : !eligible.length ? (
          <p role="alert">
            {wallet
              ? "Sending requires signer access to this active wallet."
              : "You need to be a signer of an active multisig wallet to send."}
          </p>
        ) : (
          <>
            {!wallet && (eligible.length > 1 || !target) && (
              <WalletPicker
                wallets={eligible}
                value={target?.id ?? ""}
                onSelect={setChosen}
              />
            )}
            {target && (
              <div className="space-y-2 text-sm">
                <p className="[overflow-wrap:anywhere]">
                  Fund from <strong>{walletLabel(target)}</strong> on{" "}
                  <strong>{network === 1 ? "Mainnet" : "Preprod"}</strong>.
                </p>
                {action === "append" && (
                  <p role="alert">
                    This adds a recipient to your existing{" "}
                    {snapshot.editingTxId
                      ? "pending transaction edit"
                      : "draft"}
                    . All current outputs will remain.
                  </p>
                )}
                {action === "replace" && (
                  <p role="alert" className="font-medium text-destructive">
                    Opening this wallet will discard your unsaved draft and
                    start a new multisig draft.
                  </p>
                )}
              </div>
            )}
          </>
        )}
        {(changed || error) && (
          <p role="alert">
            {changed
              ? "Your draft changed. Close this dialog and review it again."
              : error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button disabled={busy} variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              busy ||
              !!problem ||
              query.isFetching ||
              query.isError ||
              !target ||
              changed
            }
            onClick={() => void confirm()}
          >
            {action === "append"
              ? "Add to draft"
              : action === "replace"
                ? "Discard and open builder"
                : "Open builder"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
