import { createContext, useContext, useState } from "react";
import { UserRoundPlus } from "lucide-react";
import type { RecipientDirectory } from "@/hooks/useAddressLabels";
import { ContactDialog } from "@/components/pages/contacts/ContactDialog";
import { paymentProblem } from "@/lib/recipientDirectory";
import { getFirstAndLast } from "@/utils/strings";

export const TransactionRecipients = createContext<RecipientDirectory | null>(
  null,
);

export default function RecipientIdentity({ address }: { address: string }) {
  const directory = useContext(TransactionRecipients);
  const [saving, setSaving] = useState(false);
  const close = () => setSaving(false);
  const resolved = directory?.labelAddress(address);
  if (!address) return null;
  return (
    <div className="min-w-0 max-w-full space-y-1 text-xs">
      {resolved?.label && (
        <p dir="auto" className="font-medium [overflow-wrap:anywhere]">
          {resolved.label}
        </p>
      )}
      <details className="min-w-0 text-muted-foreground">
        <summary
          className="cursor-pointer break-all font-mono"
          title="Show full payment address"
        >
          {getFirstAndLast(address, 10, 8)}
        </summary>
        <p className="mt-1 select-all break-all font-mono">{address}</p>
      </details>
      {directory?.canSave &&
        resolved?.type !== "self" &&
        !directory.hasPersonal(address) &&
        !paymentProblem(address, directory.account, directory.network) && (
          <>
            <button
              type="button"
              onClick={() => setSaving(true)}
              className="inline-flex items-center gap-1.5 py-1 font-medium hover:underline"
            >
              <UserRoundPlus className="h-3.5 w-3.5" />
              Save contact
            </button>
            {saving && (
              <ContactDialog
                activeAddress={directory.account}
                recipient={address}
                action={{ mode: "add" }}
                wallets={[]}
                onClose={close}
                onSaved={close}
              />
            )}
          </>
        )}
    </div>
  );
}
