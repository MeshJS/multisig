import { useQuery } from "@tanstack/react-query";
import { Vote } from "lucide-react";
import Link from "next/link";
import { drep129, getGovernanceReader } from "@/lib/koios/governance";
import { votePreset, votePresets } from "@/lib/staking/vote-choices";
import MultisigDelegateButton from "@/components/pages/homepage/governance/drep/id/multisig-delegate-button";

function delegationTarget(id: string | null | undefined) {
  if (id === undefined) return { label: "Checking vote delegation…" };
  if (!id) return { label: "No vote delegation" };
  const preset = votePreset(id);
  if (preset) return { label: preset.label, preset };
  try {
    return { id: drep129(id), label: "Delegated to a DRep" };
  } catch {
    return { label: "Unrecognized delegation", raw: id };
  }
}

// Metadata is optional. The account record alone determines the delegation.
async function readName(network: number, id: string) {
  const metadata = await getGovernanceReader(network).get<{
    json_metadata?: { body?: { givenName?: string | { "@value"?: string } } };
  } | null>(`/governance/dreps/${id}/metadata`);
  const given = metadata?.json_metadata?.body?.givenName;
  const name = typeof given === "object" ? given?.["@value"] : given;
  return typeof name === "string" ? name.trim() : "";
}

export default function VoteDelegationStatus({
  walletId,
  network,
  dRepId,
  unavailable = false,
}: {
  walletId: string;
  network: number;
  dRepId: string | null | undefined;
  unavailable?: boolean;
}) {
  const target = delegationTarget(unavailable ? undefined : dRepId);
  const { data: name } = useQuery({
    queryKey: ["delegatedDRepName", network, target.id],
    enabled: !!target.id,
    queryFn: () => readName(network, target.id!),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const directory = `/wallets/${walletId}/governance/drep`;
  return (
    <div
      role="group"
      aria-label="Wallet vote delegation"
      className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 p-3 text-sm"
    >
      <div className="flex min-w-0 flex-1 basis-60 items-start gap-2">
        <Vote
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
        />
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">Vote delegation</p>
          <div aria-live="polite" className="break-words font-medium">
            {unavailable ? (
              "Delegation status unavailable"
            ) : target.id ? (
              <Link
                href={`${directory}/${target.id}`}
                className="block hover:underline"
              >
                <span className="text-green-700 dark:text-green-400">
                  {name ? `Delegated to ${name}` : target.label}
                </span>
                <span className="block break-all font-mono text-xs text-foreground">
                  {target.id}
                </span>
              </Link>
            ) : (
              <>
                {target.label}
                {target.raw && (
                  <span className="block break-all font-mono text-xs">
                    {target.raw}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!unavailable &&
          dRepId !== undefined &&
          votePresets.map((preset) =>
            preset === target.preset ? null : (
              <MultisigDelegateButton
                key={`${network}-${walletId}-${preset.choice}`}
                drepId={preset.choice}
              />
            ),
          )}
        <Link
          href={directory}
          className="shrink-0 px-1 font-medium text-primary hover:underline"
        >
          Browse DReps
        </Link>
      </div>
    </div>
  );
}
