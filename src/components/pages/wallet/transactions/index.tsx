import AllTransactions from "./all-transactions";
import usePendingTransactions from "@/hooks/usePendingTransactions";
import TransactionCard from "./transaction-card";
import TokenFlowTimelineSection from "./token-flow-timeline-section";
import CardBalance from "./card-balance";
import OriginalFunds from "../original-funds";
import SectionTitle from "@/components/ui/section-title";
import useAppWallet from "@/hooks/useAppWallet";
import useAddressLabels from "@/hooks/useAddressLabels";
import { TransactionRecipients } from "./recipient-identity";
import WalletDetailSkeleton from "@/components/pages/wallet/wallet-detail-skeleton";

export default function PageTransactions() {
  const { appWallet } = useAppWallet();

  const { transactions: pendingTransactions } = usePendingTransactions({
    walletId: appWallet && appWallet.id,
  });
  const directory = useAddressLabels(appWallet);

  if (appWallet === undefined) return <WalletDetailSkeleton />;

  return (
    <TransactionRecipients.Provider
      key={directory.account + appWallet.id}
      value={directory}
    >
      <div className="flex flex-1 flex-col gap-4 p-4 md:gap-6 md:p-6 lg:gap-8 lg:p-8">
        <OriginalFunds wallet={appWallet} />
        <div className="w-full">
          <CardBalance appWallet={appWallet} />
        </div>

        {pendingTransactions && pendingTransactions.length > 0 && (
          <>
            <SectionTitle>Pending Transactions</SectionTitle>
            <div className={`flex w-full justify-center`}>
              <div
                className={`grid w-full gap-4 ${
                  pendingTransactions.length === 1
                    ? "max-w-4xl"
                    : pendingTransactions.length === 2
                      ? "max-w-7xl sm:grid-cols-2"
                      : "max-w-[90rem] sm:grid-cols-2 lg:grid-cols-3"
                }`}
              >
                {pendingTransactions.map((tx) => {
                  return (
                    <TransactionCard
                      key={tx.id}
                      walletId={appWallet.id}
                      profiles={directory.profiles}
                      transaction={tx}
                    />
                  );
                })}
              </div>
            </div>
          </>
        )}
        <div className="w-full">
          <TokenFlowTimelineSection appWallet={appWallet} />
        </div>
        <SectionTitle>All Transactions</SectionTitle>
        <div className="w-full">
          <AllTransactions appWallet={appWallet} />
        </div>
      </div>
    </TransactionRecipients.Provider>
  );
}
