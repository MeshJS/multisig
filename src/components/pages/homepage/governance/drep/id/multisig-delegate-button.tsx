import { useState } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { votePreset } from "@/lib/staking/vote-choices";

const DelegationForm = dynamic(
  () => import("@/components/pages/wallet/governance/vote-delegation-form"),
  { ssr: false, loading: () => <p role="status">Loading delegation form…</p> },
);

export default function MultisigDelegateButton({ drepId }: { drepId: string }) {
  const [open, setOpen] = useState(false);
  const preset = votePreset(drepId);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {preset ? (
          <Button type="button" variant="outline" size="sm">
            {preset.label}
          </Button>
        ) : (
          <Button type="button">Delegate</Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {preset
              ? `Switch to ${preset.label}?`
              : "Delegate this wallet’s vote"}
          </DialogTitle>
          <DialogDescription className="break-words">
            {preset ? preset.description : `DRep ID ${drepId}`}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <DelegationForm
            key={drepId}
            drepId={drepId}
            close={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
