import CardUI from "@/components/ui/card-content";
import RowLabelInfo from "@/components/common/row-label-info";
import VoteDelegationStatus from "../governance/vote-delegation-status";

export interface StakingInfo {
  poolId: string;
  active: boolean;
  balance: string;
  rewards: string;
  withdrawals: string;
  /** Current on-chain vote delegation of the stake credential, if any. */
  dRepId?: string | null;
}

export default function StakingInfoCard({
  stakingInfo,
  walletId,
  network,
}: {
  stakingInfo: StakingInfo;
  walletId: string;
  network: number;
}) {
  return (
    <CardUI title="Staking Info">
      <RowLabelInfo
        label="Pool ID"
        value={stakingInfo.poolId}
        className="text-sm break-all"
      />
      <RowLabelInfo
        label="Status"
        value={stakingInfo.active ? "Active" : "Inactive"}
        className={`text-sm ${stakingInfo.active ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
      />
      <RowLabelInfo
        label="Balance"
        value={`₳ ${(Number(stakingInfo.balance) / 1_000_000)}`}
        className="text-lg font-bold"
      />
      <RowLabelInfo
        label="Withdrawable rewards"
        value={`₳ ${(Number(stakingInfo.rewards) / 1_000_000)}`}
        className="text-sm"
      />
      <RowLabelInfo
        label="Withdrawals"
        value={`₳ ${(Number(stakingInfo.withdrawals) / 1_000_000)}`}
        className="text-sm"
      />
      <VoteDelegationStatus
        walletId={walletId}
        network={network}
        dRepId={stakingInfo.dRepId ?? null}
      />
    </CardUI>
  );
}
