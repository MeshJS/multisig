import { Panel } from "@xyflow/react";
import { ChevronDown, Coins, Landmark, Plus, Users, Vote } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { GLASS_PANEL_CLASS } from "@/components/common/token-flow/flow-canvas";
import { useTxBuilderStore } from "@/lib/zustand/tx-builder";
import { cn } from "@/lib/utils";
import { useState } from "react";
import ContactPicker from "@/components/pages/contacts/ContactPicker";
import type { RecipientDirectory } from "@/hooks/useAddressLabels";

/**
 * Card-creation toolbar. The recipient buttons dispatch `addOutput` on the
 * draft — the new card appears through the flow projection and is
 * auto-selected, so the inspector opens on it immediately. The stake/vote
 * buttons open dialogs owned by the page (which holds their data
 * dependencies); a set disabled-reason renders the button disabled with the
 * reason as its tooltip.
 *
 * Below the `sm` breakpoint the toolbar would wrap into several rows and
 * cover most of the canvas, so phones get the same actions folded into a
 * single "Add" menu instead. Both variants stay in the DOM (CSS-toggled), so
 * the mobile items carry `-mobile` testids to keep locators unambiguous.
 */
export default function BuilderPalette({
  directory,
  selfAddress,
  multisigAddress,
  onAddStakeAction,
  addStakeDisabledReason,
  onAddVote,
  addVoteDisabledReason,
}: {
  directory: RecipientDirectory;
  /** The draft's source address (change target); "" while unknown. */
  selfAddress: string;
  /**
   * The multisig's address when it is NOT the source: the "Self" button then
   * adds the source and an extra button adds the multisig (the obvious
   * recipient when funding from your own wallet).
   */
  multisigAddress?: string;
  onAddStakeAction: () => void;
  addStakeDisabledReason?: string;
  onAddVote: () => void;
  addVoteDisabledReason?: string;
}) {
  const [picking, setPicking] = useState(false);
  const addOutput = useTxBuilderStore((state) => state.addOutput);
  const externalSource = !!multisigAddress && multisigAddress !== selfAddress;
  const selfLabel = externalSource ? "Source" : "Self";
  const selfDisabledReason = selfAddress
    ? undefined
    : "Set the source address first";

  return (
    <Panel
      position="top-left"
      className="max-w-[calc(100%-3.25rem)] sm:max-w-[calc(100%-8.5rem)]"
    >
      {picking && (
        <ContactPicker
          directory={directory}
          onPick={(address) => addOutput({ address })}
          onClose={() => setPicking(false)}
        />
      )}
      {/* Phones: one "Add" menu. */}
      <div className={cn("rounded-lg p-1.5 sm:hidden", GLASS_PANEL_CLASS)}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              data-testid="tx-builder-add-menu"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              data-testid="tx-builder-add-recipient-mobile"
              onClick={() => addOutput()}
            >
              <Plus className="mr-2 h-3.5 w-3.5" />
              Recipient
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="tx-builder-add-contact-mobile"
              onSelect={() => setPicking(true)}
            >
              <Users className="mr-2 h-3.5 w-3.5" /> Contacts
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="tx-builder-add-self-mobile"
              disabled={!selfAddress}
              title={selfDisabledReason}
              onClick={() => addOutput({ address: selfAddress })}
            >
              <Landmark className="mr-2 h-3.5 w-3.5" />
              {selfLabel}
            </DropdownMenuItem>
            {externalSource && (
              <DropdownMenuItem
                data-testid="tx-builder-add-multisig-mobile"
                onClick={() => addOutput({ address: multisigAddress })}
              >
                <Landmark className="mr-2 h-3.5 w-3.5" />
                Multisig
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              data-testid="tx-builder-add-stake-mobile"
              disabled={!!addStakeDisabledReason}
              title={addStakeDisabledReason}
              onClick={onAddStakeAction}
            >
              <Coins className="mr-2 h-3.5 w-3.5" />
              Stake action
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="tx-builder-add-vote-mobile"
              disabled={!!addVoteDisabledReason}
              title={addVoteDisabledReason}
              onClick={onAddVote}
            >
              <Vote className="mr-2 h-3.5 w-3.5" />
              Vote
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Tablets and up: the full toolbar. */}
      <div
        className={cn(
          "hidden flex-wrap items-center gap-1.5 rounded-lg p-1.5 sm:flex",
          GLASS_PANEL_CLASS,
        )}
      >
        <Button
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          data-testid="tx-builder-add-recipient"
          onClick={() => addOutput()}
        >
          <Plus className="h-3.5 w-3.5" />
          Add recipient
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          data-testid="tx-builder-add-contact"
          onClick={() => setPicking(true)}
        >
          <Users className="h-3.5 w-3.5" /> Contacts
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          data-testid="tx-builder-add-self"
          disabled={!selfAddress}
          title={selfDisabledReason}
          onClick={() => addOutput({ address: selfAddress })}
        >
          <Landmark className="h-3.5 w-3.5" />
          {selfLabel}
        </Button>
        {externalSource && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            data-testid="tx-builder-add-multisig"
            onClick={() => addOutput({ address: multisigAddress })}
          >
            <Landmark className="h-3.5 w-3.5" />
            Multisig
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          data-testid="tx-builder-add-stake"
          disabled={!!addStakeDisabledReason}
          title={addStakeDisabledReason}
          onClick={onAddStakeAction}
        >
          <Coins className="h-3.5 w-3.5" />
          Stake action
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          data-testid="tx-builder-add-vote"
          disabled={!!addVoteDisabledReason}
          title={addVoteDisabledReason}
          onClick={onAddVote}
        >
          <Vote className="h-3.5 w-3.5" />
          Vote
        </Button>
      </div>
    </Panel>
  );
}
