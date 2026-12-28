import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import StakingActionCard from "./StakingActions/stakingActionCard";
import useMultisigWallet from "@/hooks/useMultisigWallet";
import { useSiteStore } from "@/lib/zustand/site";
import { getProvider } from "@/utils/get-provider";
import StakingInfoCard, { type StakingInfo } from "./stakingInfoCard";
import PoolSelector from "./poolSelector";
import useAppWallet from "@/hooks/useAppWallet";
import { AUTO_ABSTAIN_DREP } from "@/lib/tx-draft/drep";
import { NO_CONFIDENCE_DREP, isValidStakingDRep } from "@/utils/stakingCertificates";
import { Input } from "@/components/ui/input";
import { isCurrentPool } from "@/utils/normalizePoolId";

type DRepMode = "abstain" | "noConfidence" | "custom";

type StakeAccount = {
  pool_id: string | null;
  active: boolean;
  controlled_amount: string;
  withdrawable_amount: string;
  withdrawals_sum: string;
  drep_id: string | null;
};

export default function PageStaking() {
  const { multisigWallet } = useMultisigWallet();
  const { appWallet } = useAppWallet();
  const network = useSiteStore((state) => state.network);

  const [selectedPoolHex, setSelectedPoolHex] = useState<string | null>(null);

  const [dRepMode, setDRepMode] = useState<DRepMode>("abstain");
  const [customDRep, setCustomDRep] = useState("");

  // Staking always pairs the pool with a DRep; undefined keeps the actions disabled.
  const dRep: string | undefined =
    dRepMode === "abstain"
      ? AUTO_ABSTAIN_DREP
      : dRepMode === "noConfidence"
        ? NO_CONFIDENCE_DREP
        : isValidStakingDRep(customDRep.trim())
          ? customDRep.trim()
          : undefined;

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
        dRepId: data.drep_id,
      };
    },
  });

  if (isError) return <p role="alert">Staking details are unavailable. Refresh to try again.</p>;
  if (!stakingInfo) return <p>Loading staking info...</p>;

  return (
    <div>
      <div className="p-4">
        <StakingInfoCard stakingInfo={stakingInfo} />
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
      {!stakingInfo.dRepId && (
      <div className="mt-4 p-4">
        <label htmlFor="staking-drep-mode" className="mb-1 block text-sm font-medium text-foreground">
          Governance vote delegation (DRep) — required when staking:
        </label>
        <select
          id="staking-drep-mode"
          value={dRepMode}
          onChange={(e) => setDRepMode(e.target.value as DRepMode)}
          className="h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-base text-foreground shadow-sm [color-scheme:light] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:[color-scheme:dark] sm:text-sm"
        >
          <option value="abstain">Auto-Abstain</option>
          <option value="noConfidence">No-Confidence</option>
          <option value="custom">Choose a DRep (drep1...)</option>
        </select>
        {dRepMode === "custom" && (
          <Input
            type="text"
            value={customDRep}
            onChange={(e) => setCustomDRep(e.target.value)}
            placeholder="drep1..."
            aria-label="Custom DRep ID"
            className="mt-2"
          />
        )}
        {dRepMode === "custom" && !dRep && customDRep && (
          <p className="mt-1 text-xs text-red-600 dark:text-red-400">Not a valid DRep id.</p>
        )}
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
