import { useState } from "react";
import Link from "next/link";
import { ArrowRightLeft } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { useSiteStore } from "@/lib/zustand/site";
import { useUserStore } from "@/lib/zustand/user";
import type { Wallet } from "@/types/wallet";
import { api } from "@/utils/api";

function ada(amount: bigint) {
  const whole = amount / 1000000n;
  const fraction = (amount % 1000000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return "₳" + whole.toLocaleString("en-US") + (fraction ? "." + fraction : "");
}

export default function OriginalFunds({ wallet }: { wallet: Wallet }) {
  const network = useSiteStore((s) => s.network);
  const user = useUserStore((s) => s.userAddress);
  if (
    !wallet.capabilities?.originalAddress ||
    !user ||
    (network !== 0 && network !== 1)
  )
    return null;
  const sources = wallet.capabilities.alternateAddresses ?? [
    wallet.capabilities.originalAddress,
  ];
  return (
    <>
      {sources.map((source) => (
        <FundsNotice
          key={wallet.id + wallet.address + user + source}
          wallet={wallet}
          network={network}
          source={source}
        />
      ))}
    </>
  );
}

function FundsNotice({
  wallet,
  network,
  source,
}: {
  wallet: Wallet;
  network: 0 | 1;
  source: string;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState("");
  const utils = api.useUtils();
  const input = { walletId: wallet.id, network, source };
  const status = api.transaction.originalFunds.useQuery(
    { ...input, review: false },
    { refetchInterval: 60_000, staleTime: 15_000, retry: 1 },
  );
  const preview = api.transaction.originalFunds.useQuery(
    { ...input, review: true },
    {
      enabled: open && !status.data?.blocked,
      staleTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const propose = api.transaction.proposeOriginalTransfer.useMutation({
    onSuccess: () => {
      setOpen(false);
      void utils.transaction.getPendingTransactions.invalidate({
        walletId: wallet.id,
      });
      void utils.transaction.getAllTransactions.invalidate({
        walletId: wallet.id,
      });
      toast({
        title: "Transfer proposed",
        description:
          "Review and sign it under Pending Transactions. No funds have moved yet.",
      });
    },
    onSettled: () => {
      void status.refetch();
    },
  });
  if (status.isError)
    return (
      <Alert>
        <AlertDescription>
          Could not check the alternate address.{" "}
          <Button
            variant="link"
            size="sm"
            onClick={() => void status.refetch()}
          >
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  const funds = status.data;
  if (!funds || funds.destination !== wallet.address || funds.source !== source)
    return null;

  const snapshot = JSON.stringify([funds.assets, funds.blocked]);
  if (dismissed === snapshot && !open) return null;
  const balance = BigInt(
    funds.assets.find((a) => a.unit === "lovelace")?.quantity ?? "0",
  );
  const tokens = funds.assets.filter((a) => a.unit !== "lovelace");
  const pending = funds.blocked === "pending";
  const shared = funds.blocked === "shared";
  const current = preview.data;
  const matches =
    current?.source === funds.source &&
    current.destination === funds.destination &&
    JSON.stringify(current.assets) === JSON.stringify(funds.assets);
  const review =
    matches && !funds.blocked && !preview.isError && !preview.isFetching
      ? current.review
      : null;

  return (
    <Alert className="border-blue-300 bg-blue-50/60 dark:border-blue-900 dark:bg-blue-950/20">
      <ArrowRightLeft className="size-4" />
      <AlertTitle>Funds at another wallet address</AlertTitle>
      <AlertDescription className="space-y-3">
        <p className="font-mono text-xs">
          {source.slice(0, 16)}…{source.slice(-10)}
        </p>
        <p>
          <strong>
            {ada(balance)}
            {tokens.length > 0 &&
              ` and ${tokens.length} native asset${tokens.length === 1 ? "" : "s"}`}
          </strong>
        </p>
        <p>
          {pending
            ? "A pending or recently submitted transaction already uses these funds."
            : shared
              ? "Another registered wallet may use this address. Transfers from this notice are disabled."
              : "These funds are separate from your default balance. You can propose moving them to your default address."}
        </p>
        <div className="flex flex-wrap gap-2">
          {pending ? (
            <Button asChild size="sm">
              <Link href={`/wallets/${wallet.id}/transactions`}>
                View transactions
              </Link>
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                propose.reset();
                setOpen(true);
              }}
            >
              {shared ? "View details" : "Review transfer"}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDismissed(snapshot)}
          >
            Dismiss
          </Button>
        </div>
      </AlertDescription>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!propose.isPending) setOpen(value);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {shared
                ? "Alternate address"
                : "Move funds to your default address"}
            </DialogTitle>
            <DialogDescription>
              {shared
                ? "Another wallet may use this address. Check its registration before moving funds."
                : "This creates an unsigned proposal. The usual wallet signatures are required before funds move."}
            </DialogDescription>
          </DialogHeader>
          <dl className="min-w-0 space-y-3 text-sm">
            <div>
              <dt className="font-medium">From</dt>
              <dd className="break-all font-mono text-xs">{funds.source}</dd>
            </div>
            <div>
              <dt className="font-medium">Default address</dt>
              <dd className="break-all font-mono text-xs">
                {funds.destination}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt>Original balance</dt>
              <dd>{ada(balance)}</dd>
            </div>
            {review && (
              <>
                <div className="flex justify-between">
                  <dt>Network fee</dt>
                  <dd>{ada(BigInt(review.fee))}</dd>
                </div>
                <div className="flex justify-between font-semibold">
                  <dt>ADA arriving</dt>
                  <dd>{ada(balance - BigInt(review.fee))}</dd>
                </div>
              </>
            )}
          </dl>
          {tokens.length > 0 && (
            <details className="min-w-0 text-sm">
              <summary className="cursor-pointer">
                All native assets and NFTs ({tokens.length})
              </summary>
              <ul className="mt-2 space-y-2">
                {tokens.map((a) => (
                  <li className="break-all font-mono text-xs" key={a.unit}>
                    {a.quantity} × {a.unit}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!shared && !review && (
            <p role="status" className="text-sm">
              {pending
                ? "These inputs are already reserved."
                : preview.isFetching
                  ? "Checking inputs and calculating the fee…"
                  : (preview.error?.message ??
                    "Funds changed. Close and refresh before reviewing again.")}
            </p>
          )}
          {propose.error && (
            <p role="alert" className="text-sm text-destructive">
              {propose.error.message}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={propose.isPending}
              onClick={() => setOpen(false)}
            >
              Close
            </Button>
            {!shared && (
              <Button
                disabled={!review || propose.isPending || propose.isError}
                onClick={() =>
                  review && propose.mutate({ ...input, hash: review.hash })
                }
              >
                {propose.isPending ? "Creating proposal…" : "Create proposal"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Alert>
  );
}
