import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import SectionTitle from "@/components/ui/section-title";
import Pagination from "@/components/common/overall-layout/pagination";
import { getGovernanceReader, type DrepFilter } from "@/lib/koios/governance";
import Link from "next/link";
import { useRouter } from "next/router";
import usePublicNetwork from "@/hooks/usePublicNetwork";
import DelegateButton from "./id/delegate-slot";
import RowLabelInfo from "@/components/common/row-label-info";
import { TooltipProvider } from "@/components/ui/tooltip";
import ActiveIndicator from "./activeIndicator";
import ScriptIndicator from "./scriptIndicator";
import { Button } from "@/components/ui/button";

export default function DrepOverviewPage() {
  const network = usePublicNetwork();
  return <DrepDirectory key={network} network={network} />;
}

function DrepDirectory({ network }: { network: number }) {
  const router = useRouter();
  const walletId = router.pathname.startsWith("/wallets/") && typeof router.query.wallet === "string"
    ? router.query.wallet : undefined;
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [filter, setFilter] = useState<DrepFilter>("active");
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["drepDirectory", network, filter, currentPage, pageSize, order],
    queryFn: () => getGovernanceReader(network).directory(currentPage, pageSize, order, filter),
    retry: 1,
  });
  const totalAda = data ? Number(data.totalLovelace) / 1_000_000 : undefined;

  return (
    <TooltipProvider>
      <div className="flex flex-col gap-8 p-4 text-foreground md:p-8">
        {walletId && (
          <Link href={`/wallets/${walletId}/staking`} className="w-fit text-sm text-primary hover:underline">
            ← Back to staking
          </Link>
        )}
        <SectionTitle>DRep Overview</SectionTitle>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(["all", "active", "inactive"] as const).map((status) => (
            <div key={status} className="rounded-md border bg-muted/30 p-3">
              <div className="text-xs text-muted-foreground">
                {status === "all" ? "Registered DReps" : status === "active" ? "Active" : "Inactive"}
              </div>
              <div className="mt-1 text-xl font-semibold text-foreground">
                {data?.counts[status] ?? "—"}
              </div>
            </div>
          ))}
          <div className="rounded-md border bg-muted/30 p-3">
            <div className="text-xs text-muted-foreground">ADA delegated to registered DReps</div>
            <div className="mt-1 text-xl font-semibold text-foreground">
              {totalAda === undefined ? "—" : `${totalAda.toLocaleString("en", {
                notation: "compact",
                maximumFractionDigits: 2,
              })} ₳`}
            </div>
          </div>
        </div>

        {/* Filter controls */}
        <div className="flex flex-wrap gap-2">
          {(["all", "active", "inactive"] as const).map((f) => (
            <Button
              key={f}
              size="sm"
              variant={filter === f ? "default" : "secondary"}
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
                setCurrentPage(1);
              }}
            >
              {f === "all" ? "All" : f === "active" ? "Active" : "Inactive"}
            </Button>
          ))}
        </div>

        {/* Pagination Component */}
        <Pagination
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          pageSize={pageSize}
          setPageSize={setPageSize}
          order={order}
          setOrder={(value) => {
            setOrder(value);
            setCurrentPage(1);
          }}
          onLastPage={!data || currentPage * pageSize >= data.counts[filter]}
        />

        {/* DRep List */}
        <div className="flex flex-col gap-4">
          {isPending ? (
            <p role="status">Loading DReps...</p>
          ) : isError ? (
            <div role="alert">
              Unable to load DReps.{" "}
              <Button variant="outline" size="sm" onClick={() => void refetch()}>
                Try again
              </Button>
            </div>
          ) : data.profiles.length === 0 ? (
            <p className="text-muted-foreground">
              {filter === "all" ? "No registered DReps found." : `No ${filter} DReps found.`}
            </p>
          ) : (
            data.profiles.map(({ details, metadata }) => {
              const drepId = details.drep_id;
              const givenName =
                typeof metadata?.json_metadata?.body?.givenName === "object"
                  ? metadata.json_metadata.body.givenName["@value"] ||
                    "Unknown Name"
                  : metadata?.json_metadata?.body?.givenName || "Unknown Name";
              const isActive = details?.is_active ?? false;
              const imageUrl =
                metadata?.json_metadata?.body?.image?.contentUrl || null;
              const adaAmount = details?.amount
                ? (parseInt(details.amount, 10) / 1_000_000).toFixed(2) + " ₳"
                : "";
              const isScript = details?.has_script;

              return (
                <div
                  key={drepId}
                  className="flex flex-wrap items-center gap-4 rounded-lg border-y border-border p-4 shadow-sm"
                >
                  {/* Profile Image or Placeholder */}
                  {imageUrl ? (
                    <img
                      src={imageUrl}
                      alt={givenName}
                      className="h-12 w-12 rounded-full object-cover"
                    />
                  ) : (
                    <svg
                      className="h-12 w-12 text-muted-foreground"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      viewBox="0 0 24 24"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <circle cx="12" cy="7" r="4"></circle>
                      <path d="M5 21c0-4 3-7 7-7s7 3 7 7"></path>
                    </svg>
                  )}

                  {/* DRep Info */}
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <ActiveIndicator isActive={isActive} />
                      {/* DRep Name */}
                      <Link
                        href={`${walletId ? `/wallets/${walletId}` : ""}/governance/drep/${drepId}`}
                        passHref
                        className="min-w-0"
                      >
                        <div className="cursor-pointer truncate text-lg font-semibold text-foreground hover:underline">
                          {givenName}
                        </div>
                      </Link>
                      {isScript && <ScriptIndicator hasScript={isScript} />}
                    </div>

                    {/* DRep ID directly under name */}
                    <RowLabelInfo
                      label="DRep ID:"
                      value={drepId}
                      copyString={drepId}
                      className="text-sm text-gray-400"
                    />
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                      {details?.expires_epoch_no != null && (
                        <span>Expires in epoch {details.expires_epoch_no}</span>
                      )}
                      {details?.hex && (
                        <span className="font-mono">hex: {details.hex.slice(0, 16)}…</span>
                      )}
                    </div>
                  </div>

                  {/* ADA Amount (Larger, Aligned Right) */}
                  <p className="flex-shrink-0 whitespace-nowrap text-lg font-semibold text-foreground">
                    {adaAmount}
                  </p>

                  {/* Delegate Button */}
                  {details.amount && <DelegateButton drepid={drepId} />}
                </div>
              );
            })
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
