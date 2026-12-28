import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { UTxO } from "@meshsdk/core";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import UTxOSelector from "@/components/pages/wallet/new-transaction/utxoSelector";
import useAppWallet from "@/hooks/useAppWallet";
import useTransaction from "@/hooks/useTransaction";
import { useSiteStore } from "@/lib/zustand/site";
import { useUserStore } from "@/lib/zustand/user";
import { fetchDrepStatus } from "@/lib/governance/drep-status";
import { fetchStakeAccountStatus } from "@/lib/staking/stake-account-status";
import { getProvider } from "@/utils/get-provider";
import { getTxBuilder } from "@/utils/get-tx-builder";
import { buildWalletVoteDelegation } from "@/utils/stakingCertificates";

export default function MultisigDelegateButton({ drepId }: { drepId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>Delegate</Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Delegate this wallet’s vote</DialogTitle>
          <DialogDescription className="break-all">
            DRep ID {drepId}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <DelegationForm
            key={drepId}
            drepId={drepId}
            close={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DelegationForm({
  drepId,
  close,
}: {
  drepId: string;
  close: () => void;
}) {
  const { appWallet, isLoading } = useAppWallet();
  const { newTransaction } = useTransaction();
  const network = useSiteStore((s) => s.network);
  const [inputs, setInputs] = useState<UTxO[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reward = appWallet?.capabilities?.stakeAddress;
  const signer = useUserStore((s) => s.userAddress);
  const current = useRef(0);
  useEffect(() => {
    // Invalidate an in-flight request if the dialog closes or its wallet changes.
    return () => {
      current.current += 1;
    };
  }, [appWallet?.id, appWallet?.address, network, signer]);
  const status = useQuery({
    queryKey: ["walletVoteDelegation", network, reward, drepId],
    enabled: !!reward && !!appWallet?.stakeScriptCbor,
    queryFn: async () => {
      if (!reward) throw new Error("Missing stake credential");
      const provider = getProvider(network);
      const [account, drep] = await Promise.all([
        fetchStakeAccountStatus(provider, reward),
        fetchDrepStatus(provider, drepId),
      ]);
      return { registered: account.active, available: drep.active };
    },
  });

  if (isLoading) return <p>Loading wallet…</p>;
  if (!appWallet || !reward || !appWallet.stakeScriptCbor)
    return (
      <p role="alert">
        This wallet needs a staking credential before it can delegate.
      </p>
    );
  if (status.isError)
    return (
      <p role="alert">
        Could not verify staking and DRep registration. Please try again.
      </p>
    );
  if (!status.data) return <p>Checking registration…</p>;
  if (!status.data.available)
    return <p role="alert">This DRep is no longer registered.</p>;
  const { registered } = status.data;

  async function propose() {
    if (!appWallet || busy) return;
    const request = current.current;
    setBusy(true);
    setError("");
    try {
      const txBuilder = await getTxBuilder(network);
      buildWalletVoteDelegation(
        txBuilder,
        appWallet,
        inputs,
        drepId,
        registered,
      );
      await newTransaction({
        txBuilder,
        description: `Delegate voting power to ${drepId}`,
        isCurrent: () => current.current === request,
      });
      close();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create the delegation.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="text-sm">
        Delegate voting power from <strong>{appWallet.name}</strong>. Your stake
        pool stays the same.
      </p>
      {!registered && (
        <p className="text-sm">
          This transaction will also register the wallet’s stake credential and
          pay the required deposit.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Wait for confirmation before returning to staking to choose a pool.
      </p>
      <UTxOSelector
        appWallet={appWallet}
        network={network}
        onSelectionChange={setInputs}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button
        onClick={propose}
        disabled={busy || status.isFetching || !inputs.length}
      >
        {busy
          ? "Preparing delegation…"
          : registered
            ? "Delegate vote"
            : "Register stake and delegate vote"}
      </Button>
    </>
  );
}
