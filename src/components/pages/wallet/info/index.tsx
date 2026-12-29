import useAppWallet from "@/hooks/useAppWallet";
import useMultisigWallet from "@/hooks/useMultisigWallet";
import CardInfo from "./card-info";
import CardSigners from "./signers/card-signers";
import { RegisterWallet } from "./register-wallet";
import { ManageContacts } from "./manage-contacts";
import { MigrateWallet } from "./migrate-wallet";
import { TransferWallet } from "./transfer-wallet";
import { ArchiveWallet } from "./archive-wallet";
import { DownloadBackup } from "./download-backup";
import { UpgradeStakingWallet } from "./upgrade-staking-wallet";
import OriginalFunds from "../original-funds";
import ProxyControlCard from "./proxy-control";
import { UpgradeGovernanceWallet } from "./upgrade-governance-wallet";
import WalletDetailSkeleton from "@/components/pages/wallet/wallet-detail-skeleton";
import { WalletNotificationSettings } from "./wallet-notification-settings";
import McpActivityCard from "./mcp-activity";

export default function WalletInfo() {
  const { appWallet } = useAppWallet();
  const { multisigWallet } = useMultisigWallet();

  if (appWallet === undefined) return <WalletDetailSkeleton />;

  return (
    <div className="flex w-full flex-1 flex-col gap-4 p-3 sm:p-4 md:gap-6 md:p-6 lg:gap-8 lg:p-8 max-w-7xl mx-auto">
      {/* Flex stacking contains legacy grid spans on shared/conditional cards. */}
      <div data-testid="overview-stack" className="flex min-w-0 flex-col gap-4 sm:gap-6 [&>*]:min-w-0 [&>*]:w-full">
        <CardInfo appWallet={appWallet} />
        <OriginalFunds wallet={appWallet} overview />
        {multisigWallet && <UpgradeStakingWallet appWallet={appWallet} />}
        <CardSigners appWallet={appWallet} />
        {multisigWallet && (
          <RegisterWallet appWallet={appWallet} mWallet={multisigWallet} />
        )}
        <WalletNotificationSettings appWallet={appWallet} />
        <McpActivityCard appWallet={appWallet} />
        <ManageContacts appWallet={appWallet} />
        <MigrateWallet appWallet={appWallet} />
        <TransferWallet appWallet={appWallet} />
        <ProxyControlCard />
        {multisigWallet && <UpgradeGovernanceWallet mWallet={multisigWallet} />}
        <DownloadBackup appWallet={appWallet} />
        <ArchiveWallet appWallet={appWallet} />
      </div>
    </div>
  );
}
