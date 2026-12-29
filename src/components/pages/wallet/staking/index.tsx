import { useState } from "react";
import { useRouter } from "next/router";
import { useQuery } from "@tanstack/react-query";
import StakingActionCard from "./StakingActions/stakingActionCard";
import useMultisigWallet from "@/hooks/useMultisigWallet";
import { useSiteStore } from "@/lib/zustand/site";
import { getProvider } from "@/utils/get-provider";
import StakingInfoCard, { type StakingInfo } from "./stakingInfoCard";
import PoolSelector from "./poolSelector";
import useAppWallet from "@/hooks/useAppWallet";
import { AUTO_ABSTAIN_DREP, votePresets } from "@/lib/staking/vote-choices";
import { Input } from "@/components/ui/input";
import { isCurrentPool } from "@/utils/normalizePoolId";

type StakeAccount = {
  pool_id: string | null;
  active: boolean;
  controlled_amount: string;
  withdrawable_amount: string;
  withdrawals_sum: string;
  drep_id: string | null;
};

export default function PageStaking() {
  const router = useRouter();
  const { multisigWallet } = useMultisigWallet();
  const { appWallet } = useAppWallet();
  const network = useSiteStore((state) => state.network);

  const [selectedPoolHex, setSelectedPoolHex] = useState<string | null>(null);

  const [dRep, setDRep] = useState(AUTO_ABSTAIN_DREP);

  const address = appWallet?.capabilities?.stakeAddress;

  const { data: stakingInfo, isError } = useQuery({
    queryKey: ["stakingInfo", network, address],
    enabled: !!address,
    queryFn: async (): Promise<StakingInfo> => {
      const data = await getProvider(network).get<StakeAccount>(`/accounts/${address}`);
      if (!/^\d+$/.test(data.withdrawable_amount)) {
        throw new Error("Missing withdrawable rewards balance.");
      }
      return {
        poolId: data.pool_id ?? "None",
        active: data.active,
        balance: data.controlled_amount,
        rewards: data.withdrawable_amount,
        withdrawals: data.withdrawals_sum,
        dRepId: data.active ? data.drep_id : null,
      };
    },
  });

  if (isError) return <p role="alert">Staking details are unavailable. Refresh to try again.</p>;
  if (!stakingInfo || !appWallet) return <p>Loading staking info...</p>;

  return (
    <div>
      <div className="p-4">
        <StakingInfoCard stakingInfo={stakingInfo} walletId={appWallet.id} network={network} />
      </div>

      <div className="mt-4 p-4">
        <label htmlFor="staking-pool-id" className="mb-1 block text-sm font-medium text-foreground">
          Manually Enter Pool ID:
        </label>
        <Input
          id="staking-pool-id"
          type="text"
          value={selectedPoolHex ?? ""}
          onChange={(e) => setSelectedPoolHex(e.target.value)}
          placeholder="Enter pool ID"
        />
      </div>
      {selectedPoolHex && (
        <div className="mt-4 rounded border border-success/30 bg-success/10 p-4 text-green-700 dark:text-green-400">
          <p className="text-sm">
             <span className="font-semibold">Selected Pool ID:</span>{" "}
            <span className="break-all font-mono">{selectedPoolHex}</span>
          </p>
          {stakingInfo.active && isCurrentPool(stakingInfo.poolId, selectedPoolHex) && (
            <p role="status" className="mt-2 text-sm">
              This multisig is already delegated to this pool. Your signing wallet may show its own delegation.
              {!stakingInfo.dRepId && " Delegating again will also set the selected governance preference."}
            </p>
          )}
        </div>
      )}
      {!stakingInfo.dRepId && appWallet && (
        <div className="mt-4 p-4">
          <label htmlFor="staking-drep-mode" className="mb-1 block text-sm font-medium text-foreground">
            Governance vote delegation for this pool transaction
          </label>
          <select
            id="staking-drep-mode"
            aria-describedby="staking-drep-help"
            value={dRep}
            onChange={(event) => {
              const choice = event.target.value;
              if (choice === "directory") {
                void router.push(`/wallets/${appWallet.id}/governance/drep`);
                return;
              }
              setDRep(choice);
            }}
            className="h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-base text-foreground shadow-sm [color-scheme:light] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:[color-scheme:dark] sm:text-sm"
          >
            {votePresets.map(({ choice, label }) => (
              <option key={choice} value={choice}>{label}</option>
            ))}
            <option value="directory">Choose a DRep (opens Governance)</option>
          </select>
          <p id="staking-drep-help" className="mt-2 text-sm text-muted-foreground">
            Select Auto-Abstain or No-Confidence to include that choice with your pool delegation.{" "}
            “Choose a DRep” takes you to this wallet’s Governance page to browse DReps and delegate your vote.
            You can return here to finish staking.
          </p>
        </div>
      )}
      <br/>
      {appWallet && multisigWallet && (selectedPoolHex || Number(stakingInfo.rewards) > 0) && (
        <div className="mt-4 p-4">
          <StakingActionCard stakingInfo={stakingInfo} appWallet={appWallet} mWallet={multisigWallet} network={network} poolHex={selectedPoolHex ?? ""} dRep={dRep}/>
        </div>
      )}
      <br/>
      <PoolSelector
        onSelect={(poolHex) => {
          setSelectedPoolHex(poolHex);
        }}
      />
      
    </div>
  );
}
