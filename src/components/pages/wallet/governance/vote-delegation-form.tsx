import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { UTxO } from "@meshsdk/core";
import { Button } from "@/components/ui/button";
import UTxOSelector from "@/components/pages/wallet/new-transaction/utxoSelector";
import useAppWallet from "@/hooks/useAppWallet";
import useTransaction from "@/hooks/useTransaction";
import { useSiteStore } from "@/lib/zustand/site";
import { useUserStore } from "@/lib/zustand/user";
import { fetchDrepStatus } from "@/lib/governance/drep-status";
import { fetchVoteDelegationStatus } from "@/lib/staking/vote-delegation";
import { votePreset } from "@/lib/staking/vote-choices";
import { getProvider } from "@/utils/get-provider";
import { getTxBuilder } from "@/utils/get-tx-builder";
import { buildWalletVoteDelegation } from "@/utils/stakingCertificates";

export default function DelegationForm({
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
  const preset = votePreset(drepId);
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
        fetchVoteDelegationStatus(provider, reward),
        // Built-in voting choices have no DRep registration to look up.
        preset ? null : fetchDrepStatus(provider, drepId),
      ]);
      const alreadyDelegated = preset
        ? votePreset(account.dRepId) === preset
        : account.dRepId === drepId;
      return {
        registered: account.registered,
        available: drep === null || drep.active,
        alreadyDelegated,
      };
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
        Could not verify the wallet’s delegation. Please try again.
      </p>
    );
  if (!status.data) return <p>Checking registration…</p>;
  if (status.data.alreadyDelegated)
    return <p role="status">This wallet already uses this voting choice.</p>;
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
        preset?.choice ?? drepId,
        registered,
      );
      await newTransaction({
        txBuilder,
        description: `Delegate voting power to ${preset?.label ?? drepId}`,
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
        The change takes effect after the required signatures and on-chain
        confirmation.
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
