import { Label } from "@/components/ui/label";
import type { RouterOutputs } from "@/utils/api";

export type WalletBook = RouterOutputs["contact"]["listWallets"][number];

export function walletLabel(wallet: WalletBook) {
  return (wallet.name || "Untitled wallet") + " · " + wallet.id.slice(-8);
}

export function WalletPicker({
  wallets,
  value,
  onSelect,
  destination = false,
}: {
  wallets: WalletBook[];
  value: string;
  onSelect: (id: string) => void;
  destination?: boolean;
}) {
  const id = destination ? "copy-destination" : "contact-wallet";
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>
        {destination ? "Destination wallet" : "Wallet"}
      </Label>
      <select
        id={id}
        className="h-10 w-full min-w-0 truncate rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={value}
        onChange={(event) => onSelect(event.target.value)}
        required
      >
        <option value="" disabled>
          Choose a wallet
        </option>
        {wallets.map((wallet) => (
          <option key={wallet.id} value={wallet.id}>
            {walletLabel(wallet)}
          </option>
        ))}
      </select>
    </div>
  );
}
