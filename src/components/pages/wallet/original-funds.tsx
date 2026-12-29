import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { Card } from "@/components/ui/card";
import useUserWallets from "@/hooks/useUserWallets";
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
import { api, type RouterOutputs } from "@/utils/api";

function ada(amount: bigint) {
  const whole = amount / 1000000n;
  const fraction = (amount % 1000000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return "₳" + whole.toLocaleString("en-US") + (fraction ? "." + fraction : "");
}

export default function OriginalFunds({
  wallet,
  overview = false,
}: {
  wallet: Wallet;
  overview?: boolean;
}) {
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
  if (!sources.length) return null;
  const props: AddressProps = { wallet, network, user, sources };
  if (!overview) return <AddressRows {...props} expanded={false} />;
  return (
    <OtherAddresses
      key={[wallet.id, wallet.address, network, user].join(":")}
      {...props}
    />
  );
}

type AddressProps = {
  wallet: Wallet;
  network: 0 | 1;
  user: string;
  sources: string[];
};

function OtherAddresses(props: AddressProps) {
  const [expanded, setExpanded] = useState(false);
  return (
    <AddressRows
      {...props}
      expanded={expanded}
      onToggle={() => setExpanded(!expanded)}
    />
  );
}

export function AddressRows({
  wallet,
  network,
  user,
  sources,
  expanded,
  onToggle,
}: AddressProps & { expanded: boolean; onToggle?: () => void }) {
  const { wallets, needsAuthorization, isLoading } = useUserWallets();
  const utils = api.useUtils();
  const accessible = needsAuthorization ? undefined : wallets;

  // Keep every lookup subscribed even when the entire section is hidden.
  const checks = api.useQueries((query) =>
    sources.map((source) =>
      query.transaction.originalFunds(
        { walletId: wallet.id, network, source, review: false },
        { refetchInterval: 60_000, staleTime: 15_000, retry: 1 },
      ),
    ),
  );
  const rows = checks.flatMap((check, index) => {
    const funds = check.data;
    if (
      check.isError ||
      funds?.destination !== wallet.address ||
      funds.source !== sources[index] ||
      !funds.assets.some((asset) => BigInt(asset.quantity) > 0n)
    )
      return [];

    const source = funds.source;
    // Compare full receiving addresses, not signer sets or payment credentials.
    const matches = accessible?.filter(
      (w) =>
        w.id !== wallet.id &&
        w.address === source &&
        w.signersAddresses.includes(user),
    );
    const storageKey = [
      "original-funds",
      user,
      network,
      wallet.id,
      wallet.address,
      source,
    ].join(":");
    return [
      <FundsNotice
        key={storageKey}
        wallet={wallet}
        network={network}
        funds={funds}
        expanded={expanded}
        storageKey={storageKey}
        linked={matches?.find((w) => !w.isArchived) ?? matches?.[0]}
        walletList={
          accessible ? "ready" : isLoading ? "loading" : "unavailable"
        }
        checking={check.isFetching}
        refresh={() => {
          void utils.wallet.getUserWallets.invalidate({ address: user });
          void check.refetch();
        }}
      />,
    ];
  });
  if (!rows.length) return null;
  if (!onToggle) return <>{rows}</>;
  return (
    <Card className="divide-y">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium hover:bg-muted/50 sm:px-6"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        Other wallet addresses
        <ChevronDown
          aria-hidden
          className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded && (
        <div className="space-y-2 px-4 py-3 text-sm text-muted-foreground sm:px-6">
          <p>
            Earlier versions of Mesh Multisig could show different receiving
            addresses for the same wallet, especially when enabling staking.
          </p>
          <p>
            The balances below are separate from your current balance. Where
            available, you can review and propose a transfer to your current
            address.
          </p>
        </div>
      )}
      {rows}
    </Card>
  );
}

function readDismissal(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveDismissal(key: string, version: string | null) {
  try {
    if (version) window.localStorage.setItem(key, version);
    else window.localStorage.removeItem(key);
  } catch {
    // Keep dismissal in memory if browser storage is unavailable.
  }
}

type NoticeProps = {
  wallet: Wallet;
  network: 0 | 1;
  funds: NonNullable<RouterOutputs["transaction"]["originalFunds"]>;
  expanded: boolean;
  storageKey: string;
  linked?: Wallet;
  walletList: "loading" | "ready" | "unavailable";
  checking: boolean;
  refresh: () => void;
};

function FundsNotice(props: NoticeProps) {
  const { funds, expanded, storageKey, linked } = props;

  // A pending proposal may be cancelled without changing any inputs.
  useEffect(() => {
    if (funds.blocked || linked) saveDismissal(storageKey, null);
  }, [funds.blocked, linked, storageKey]);

  const available = !funds.blocked && !linked && props.walletList === "ready";
  if (!expanded && !available) return null;
  return (
    <FundedAddress
      key={[funds.noticeVersion, funds.blocked, linked?.id, available].join(
        ":",
      )}
      {...props}
      available={available}
    />
  );
}

function FundedAddress({
  wallet,
  network,
  expanded,
  storageKey,
  linked,
  walletList,
  funds,
  available,
  checking,
  refresh,
}: NoticeProps & { available: boolean }) {
  const source = funds.source;
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(() => readDismissal(storageKey));
  const utils = api.useUtils();
  const input = { walletId: wallet.id, network, source };
  const preview = api.transaction.originalFunds.useQuery(
    { ...input, review: true },
    {
      enabled: open && available,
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
      void utils.transaction.originalFunds.invalidate(input);
    },
  });

  if (!expanded && dismissed === funds.noticeVersion) return null;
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
    current.noticeVersion === funds.noticeVersion &&
    JSON.stringify(current.assets) === JSON.stringify(funds.assets);
  const review =
    matches && available && !preview.isError && !preview.isFetching
      ? current.review
      : null;

  return (
    <div
      className={
        expanded
          ? "space-y-2 px-4 py-3 text-sm sm:px-6"
          : "space-y-2 rounded-lg bg-blue-50/60 px-4 py-3 text-sm dark:bg-blue-950/20 sm:px-6"
      }
    >
      {expanded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 basis-48 break-all font-mono text-xs">
            {source}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={checking}
            onClick={refresh}
          >
            {checking ? "Checking…" : "Refresh"}
          </Button>
        </div>
      ) : (
        <h3 className="font-medium">Additional balance available</h3>
      )}
      <p className="break-words">
        <strong>
          {ada(balance)}
          {tokens.length > 0 &&
            ` and ${tokens.length} native asset${tokens.length === 1 ? "" : "s"}`}
        </strong>
        {!expanded && (
          <span className="ml-2 font-mono text-xs text-muted-foreground">
            {source.slice(0, 12)}…{source.slice(-8)}
          </span>
        )}
      </p>
      <p className="break-words">
        {linked ? (
          <>
            You can view this balance in <bdi>{linked.name}</bdi>
            {linked.isArchived && " (archived)"}.
          </>
        ) : pending ? (
          funds.pendingId ? (
            "A pending transaction uses funds from this address."
          ) : (
            "A recently submitted transaction uses funds from this address."
          )
        ) : shared ? (
          "If you’re expecting a payment, compare this address with the one used for the deposit."
        ) : walletList === "loading" ? (
          "Checking your wallets…"
        ) : walletList === "unavailable" ? (
          "We couldn’t check your other wallets. Refresh to try again."
        ) : expanded ? (
          "Moving these funds requires the usual wallet signatures."
        ) : (
          "These funds are at a previous address. You can propose moving them to your current address with the usual wallet signatures."
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {linked ? (
          <Button asChild variant="link" size="sm" className="px-0">
            <Link href={`/wallets/${linked.id}/transactions`}>Open wallet</Link>
          </Button>
        ) : pending ? (
          <Button asChild variant="link" size="sm" className="px-0">
            <Link
              href={`/wallets/${wallet.id}/transactions${funds.pendingId ? "#tx-" + funds.pendingId : ""}`}
            >
              {funds.pendingId
                ? "View pending transaction"
                : "View transactions"}
            </Link>
          </Button>
        ) : (
          (shared || available) && (
            <Button
              size="sm"
              variant={shared ? "outline" : "default"}
              onClick={() => {
                propose.reset();
                setOpen(true);
              }}
            >
              {shared ? "View details" : "Review transfer"}
            </Button>
          )
        )}
        {available && !expanded && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              saveDismissal(storageKey, funds.noticeVersion);
              setDismissed(funds.noticeVersion);
            }}
          >
            Dismiss
          </Button>
        )}
      </div>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!propose.isPending) setOpen(value);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {!available
                ? "Address details"
                : "Move funds to your default address"}
            </DialogTitle>
            <DialogDescription>
              {!available
                ? "Compare the full address with your payment record. If you need help locating the payment, check with your co-signers."
                : "This creates an unsigned proposal. The usual wallet signatures are required before funds move."}
            </DialogDescription>
          </DialogHeader>
          <dl className="min-w-0 space-y-3 text-sm">
            <div>
              <dt className="font-medium">
                {available ? "From" : "Other address"}
              </dt>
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
          {available && !review && (
            <p role="status" className="text-sm">
              {preview.isFetching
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
            {available && (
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
    </div>
  );
}
