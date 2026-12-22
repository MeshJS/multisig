import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { RecipientDirectory } from "@/hooks/useAddressLabels";

export default function ContactPicker({
  directory,
  onPick,
  onClose,
}: {
  directory: RecipientDirectory;
  onPick: (address: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const { getGroups } = directory;
  const groups = useMemo(() => getGroups(), [getGroups]);
  const needle = search.trim().toLowerCase();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col gap-3 overflow-hidden p-4 sm:max-w-xl sm:p-6">
        <DialogHeader className="pr-5 text-left">
          <DialogTitle>Choose a recipient</DialogTitle>
          <DialogDescription>
            Check the full address before selecting. Saved names do not verify
            ownership.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input
            autoFocus
            type="search"
            className="h-10 pl-9"
            placeholder="Search by name or address"
            aria-label="Search recipients"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
          {directory.loading && <p role="status">Loading contacts…</p>}
          {directory.unavailable && !directory.loading && (
            <div role="alert" className="text-sm">
              Some contacts are unavailable.{" "}
              <Button size="sm" variant="outline" onClick={directory.retry}>
                Retry
              </Button>
            </div>
          )}
          {groups.map(({ title, entries }) => {
            const rows = entries.filter(
              (row) =>
                row.address.toLowerCase().includes(needle) ||
                row.name.toLowerCase().includes(needle),
            );
            return (
              <section key={title} aria-label={title} className="space-y-1">
                <h3 className="text-sm font-semibold">{title}</h3>
                {rows.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    {needle ? "No matches" : "No recipients available"}
                  </p>
                )}
                {rows.map(({ address, name, problem, script }) => (
                  <button
                    type="button"
                    key={address}
                    disabled={!!problem}
                    className="block w-full space-y-1 rounded-lg border p-3 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-70"
                    onClick={() => {
                      onPick(address);
                      onClose();
                    }}
                  >
                    <span
                      className="block text-sm font-medium [overflow-wrap:anywhere]"
                      dir="auto"
                    >
                      {name}
                    </span>
                    {script && (
                      <span className="block text-xs text-amber-700 dark:text-amber-400">
                        Script address
                      </span>
                    )}
                    <span className="block break-all font-mono text-xs text-muted-foreground">
                      {address}
                    </span>
                    {problem && (
                      <span className="block text-xs text-destructive">
                        {problem}
                      </span>
                    )}
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
