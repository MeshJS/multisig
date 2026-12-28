import { useState } from "react";
import { Button } from "@/components/ui/button";
import CardUI from "@/components/ui/card-content";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { useUserStore } from "@/lib/zustand/user";
import { useWalletBalancesStore } from "@/lib/zustand/wallet-balances";
import type { Wallet } from "@/types/wallet";
import { api } from "@/utils/api";
import { requiredApprovals } from "@/utils/walletAddressMode";

export function UpgradeStakingWallet({ appWallet }: { appWallet: Wallet }) {
  if (appWallet.capabilities?.canStake || appWallet.rawImportBodies?.multisig)
    return null;
  const destination = appWallet.capabilities?.stakingUpgradeAddress;
  if (!destination)
    return (
      <CardUI title="Staking">
        <p className="text-sm text-muted-foreground">
          {appWallet.stakeCredentialHash
            ? "This wallet uses an external stake credential."
            : "Each signer can add their stake key under Edit Signers. Adding a key keeps the current receiving address."}
        </p>
      </CardUI>
    );
  return (
    <AddressChange
      key={appWallet.id + destination}
      wallet={appWallet}
      destination={destination}
    />
  );
}

function AddressChange({
  wallet,
  destination,
}: {
  wallet: Wallet;
  destination: string;
}) {
  const [reviewer, setReviewer] = useState<string>();
  const user = useUserStore((s) => s.userAddress);
  const utils = api.useUtils();
  const required = requiredApprovals(wallet);
  const votes = wallet.rawImportBodies?.stakingUpgrade;
  const approvals =
    votes?.destination === destination && votes.source === wallet.address
      ? votes.approvals
      : [];
  const approved = !!user && approvals.includes(user);
  const change = api.wallet.approveStakingUpgrade.useMutation({
    onSuccess: ({ upgraded }, input) => {
      setReviewer(undefined);
      if (upgraded) {
        useWalletBalancesStore.getState().clearBalance(wallet.id);
        void utils.wallet.getUserWallets.invalidate();
        void utils.transaction.originalFunds.invalidate({
          walletId: wallet.id,
        });
      }
      toast({
        title: upgraded
          ? "Receiving address updated"
          : input.approve
            ? "Approval recorded"
            : "Approval withdrawn",
        description: upgraded
          ? "No funds moved. Update any shared payment details."
          : "The current receiving address is unchanged.",
      });
    },
    onError: (error) =>
      toast({
        title: "Could not update approval",
        description: error.message,
        variant: "destructive",
      }),
    onSettled: () => utils.wallet.getWallet.invalidate({ walletId: wallet.id }),
  });

  return (
    <CardUI
      title="Enable staking"
      description="Optional. Keep using your current address or switch to a staking address."
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">
          {approvals.length} of {required} required approvals
          {approved && " · You approved"}
        </p>
        <Button
          variant="outline"
          disabled={
            !user || !wallet.signersAddresses.includes(user) || change.isPending
          }
          onClick={() => setReviewer(user)}
        >
          Review address change
        </Button>
      </div>
      <Dialog
        open={!!reviewer && reviewer === user}
        onOpenChange={(open) => {
          if (!open) setReviewer(undefined);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Switch to a staking address?</DialogTitle>
            <DialogDescription>
              Once {required}{" "}
              {required === 1 ? "signer approves" : "signers approve"}, this
              wallet will use the new receiving address for everyone. Update any
              saved payment details after the switch.
            </DialogDescription>
          </DialogHeader>
          <dl className="space-y-2 text-sm">
            <dt className="font-medium">Current address</dt>
            <dd className="break-all font-mono text-xs">{wallet.address}</dd>
            <dt className="font-medium">New staking address</dt>
            <dd className="break-all font-mono text-xs">{destination}</dd>
          </dl>
          <p className="text-sm">
            No ADA or tokens will move. Funds at the original address will
            appear separately. Moving them requires a separate transaction with
            the usual signatures and network fee.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReviewer(undefined)}>
              Close
            </Button>
            <Button
              disabled={!user || change.isPending}
              onClick={() =>
                user &&
                change.mutate({
                  walletId: wallet.id,
                  activeAddress: user,
                  source: wallet.address,
                  destination,
                  approve: !approved,
                })
              }
            >
              {approved ? "Withdraw approval" : "Approve address change"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CardUI>
  );
}
