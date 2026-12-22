import { useState, type FormEvent } from "react";
import { TRPCClientError } from "@trpc/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { api, type RouterOutputs } from "@/utils/api";
import { walletLabel, WalletPicker, type WalletBook } from "./WalletPicker";

type Contact = RouterOutputs["personalContact"]["list"][number];
export type ContactAction =
  | { mode: "add"; contact?: never }
  | { mode: "edit" | "delete" | "copy"; contact: Contact };

export function ContactDialog({
  activeAddress,
  action,
  signer,
  recipient,
  wallet,
  wallets,
  onClose,
  onSaved,
}: {
  activeAddress: string;
  action: ContactAction;
  recipient?: string;
  signer?: { name: string; address: string };
  wallet?: WalletBook;
  wallets: WalletBook[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { mode, contact } = action;
  const copying = mode === "copy";
  const deleting = mode === "delete";
  const [destination, setDestination] = useState("");
  const [name, setName] = useState(contact?.name ?? signer?.name ?? "");
  const [address, setAddress] = useState(
    recipient ?? contact?.address ?? signer?.address ?? "",
  );
  const [description, setDescription] = useState(
    copying ? "" : (contact?.description ?? ""),
  );
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const utils = api.useUtils();
  const create = api.personalContact.create.useMutation();
  const update = api.personalContact.update.useMutation();
  const remove = api.personalContact.delete.useMutation();
  const sharedCreate = api.contact.create.useMutation();
  const sharedUpdate = api.contact.update.useMutation();
  const sharedRemove = api.contact.delete.useMutation();

  const target = copying ? wallets.find((w) => w.id === destination) : wallet;
  const unavailable = copying && !!destination && !target;
  const changingAddress = mode === "edit" && address.trim() !== contact.address;
  const needsReview = copying || changingAddress;
  const title = recipient
    ? "Save contact"
    : signer && mode === "add"
      ? "Save to My Contacts"
      : deleting
        ? "Delete contact"
        : copying
          ? "Copy to wallet"
          : mode === "edit"
            ? "Edit contact"
            : "Add contact";
  const submitText = recipient
    ? "Save contact"
    : signer && mode === "add"
      ? "Save contact"
      : deleting
        ? "Delete contact"
        : needsReview && !review
          ? "Review changes"
          : copying
            ? "Confirm copy"
            : changingAddress
              ? "Confirm address change"
              : mode === "edit"
                ? "Save changes"
                : "Add contact";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (copying && !target)) return;
    setError("");
    const fields = {
      activeAddress,
      name: name.trim(),
      address: recipient ?? signer?.address ?? address.trim(),
      description: description.trim() || null,
    };
    if (!deleting && (!fields.name || !fields.address)) {
      setError("Enter a name and a payment address.");
      return;
    }
    if (needsReview && !review) {
      setReview(true);
      return;
    }
    setBusy(true);
    try {
      if (mode === "delete") {
        await (wallet ? sharedRemove : remove).mutateAsync({
          activeAddress,
          id: contact.id,
        });
      } else if (mode === "edit") {
        await (wallet ? sharedUpdate : update).mutateAsync({
          activeAddress,
          id: contact.id,
          ...(fields.name !== contact.name && { name: fields.name }),
          ...(fields.description !== contact.description && {
            description: fields.description,
          }),
          ...(changingAddress && { address: fields.address }),
        });
      } else if (target) {
        await sharedCreate.mutateAsync({ ...fields, walletId: target.id });
      } else {
        await create.mutateAsync(fields);
      }
      if (target) {
        void utils.contact.getAll.invalidate({ walletId: target.id });
        void utils.contact.getByAddress.invalidate({ walletId: target.id });
      }
      // useContactCache invalidates personalContact.list on successful mutations.
      onSaved();
      toast({
        title: copying
          ? "Contact copied to wallet"
          : deleting
            ? "Contact deleted"
            : mode === "edit"
              ? "Contact updated"
              : "Contact added",
      });
    } catch (cause) {
      const code =
        cause instanceof TRPCClientError
          ? (cause.data as { code?: string } | undefined)?.code
          : undefined;
      if (code === "CONFLICT") {
        if (signer || recipient)
          void utils.personalContact.list.invalidate({ activeAddress });
        setError(
          "This address is already saved in that book. No contacts were changed.",
        );
      } else if (code === "BAD_REQUEST") {
        setError(
          "Enter a valid Cardano payment address on the connected network.",
        );
      } else if (
        code === "FORBIDDEN" ||
        code === "NOT_FOUND" ||
        code === "UNAUTHORIZED"
      ) {
        setError(
          "The contact or wallet is unavailable. Check your access and try again.",
        );
        void utils.contact.listWallets.invalidate({ activeAddress });
        void utils.auth.getWalletSession.invalidate({ address: activeAddress });
        if (wallet)
          void utils.contact.getAll.invalidate({
            activeAddress,
            walletId: wallet.id,
          });
        if (!target)
          void utils.personalContact.list.invalidate({ activeAddress });
      } else {
        setError("Could not save this change. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="grid-cols-1">
        <DialogHeader className="min-w-0 pr-4 text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {signer
              ? contact
                ? "This signer is already in My Contacts. Changes here are private."
                : "Check the signer’s payment address and choose a private name. This won’t change the wallet."
              : copying
                ? "My Contacts → Wallet Contacts. Your private notes stay in My Contacts."
                : wallet
                  ? "Wallet Contacts · " +
                    walletLabel(wallet) +
                    ". Changes affect all members."
                  : "My Contacts · Only you can see this entry."}
          </DialogDescription>
        </DialogHeader>
        <form className="min-w-0 space-y-4" onSubmit={submit}>
          {deleting || review ? (
            <div className="space-y-3 text-sm">
              {deleting ? (
                <p>
                  This will remove the following contact from this book. You
                  cannot undo this action.
                </p>
              ) : copying ? (
                <p className="[overflow-wrap:anywhere]">
                  Members of <strong>{target && walletLabel(target)}</strong>{" "}
                  will see and can edit this independent copy.
                </p>
              ) : (
                <p>
                  Check both addresses before saving. Future payments to this
                  contact will use the new address.
                </p>
              )}
              <div className="space-y-2 rounded-md border bg-muted/40 p-3">
                <p
                  dir="auto"
                  className="font-semibold [overflow-wrap:anywhere]"
                >
                  {name.trim()}
                </p>
                {changingAddress && (
                  <div>
                    Current address
                    <p className="break-all font-mono text-xs">
                      {contact.address}
                    </p>
                  </div>
                )}
                <div>
                  {changingAddress ? "New address" : "Payment address"}
                  <p className="break-all font-mono text-xs">
                    {address.trim()}
                  </p>
                </div>
                {copying && (
                  <div>
                    Shared description
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {description.trim() || "None"}
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              {copying && (
                <WalletPicker
                  destination
                  wallets={wallets}
                  value={target?.id ?? ""}
                  onSelect={setDestination}
                />
              )}
              <div className="grid min-w-0 gap-2">
                <Label htmlFor="contact-name">
                  {copying ? "Shared name" : "Name"}
                </Label>
                <Input
                  id="contact-name"
                  required
                  maxLength={128}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="grid min-w-0 gap-2">
                <Label htmlFor="contact-address">Payment address</Label>
                <Textarea
                  id="contact-address"
                  className="break-all font-mono text-xs"
                  required
                  readOnly={copying || !!signer || !!recipient}
                  maxLength={512}
                  rows={3}
                  spellCheck={false}
                  autoCapitalize="none"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Cardano payment address"
                />
              </div>
              <div className="grid min-w-0 gap-2">
                <Label htmlFor="contact-description">
                  {wallet || copying ? "Shared description" : "Private notes"}{" "}
                  (optional)
                </Label>
                <Textarea
                  id="contact-description"
                  value={description}
                  maxLength={1000}
                  rows={3}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            </fieldset>
          )}
          {(error || unavailable) && (
            <p role="alert" className="text-sm text-destructive">
              {unavailable
                ? "This wallet is no longer available. Choose another destination."
                : error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (review) {
                  setReview(false);
                  setError("");
                } else onClose();
              }}
            >
              {review ? "Back" : "Cancel"}
            </Button>
            <Button
              type="submit"
              disabled={busy || (copying && !target)}
              variant={deleting ? "destructive" : "default"}
            >
              {busy ? "Saving…" : submitText}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
