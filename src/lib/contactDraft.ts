import { useTxBuilderStore } from "@/lib/zustand/tx-builder";
import { paymentProblem } from "@/lib/recipientDirectory";

type Builder = ReturnType<typeof useTxBuilderStore.getState>;
export type Funding = { walletId: string; account: string; network: number };

export function draftAction(
  { draft, walletId, editingTxId }: Builder,
  destination: string,
) {
  const dirty =
    editingTxId ||
    draft.outputs.length ||
    draft.metadata ||
    draft.description ||
    draft.certificates.length ||
    draft.votes.length ||
    draft.requiredSigners?.length ||
    draft.scriptInputs.length ||
    draft.collateral ||
    draft.utxoSelection.mode !== "auto" ||
    draft.source.kind !== "multisig";
  if (!dirty) return "new";
  return walletId === destination && draft.source.kind === "multisig"
    ? "append"
    : "replace";
}

// The routing handoff lives only in this browser tab. Keep the exact draft
// snapshot the user confirmed so a later edit can never be discarded silently.
type Selection = Funding & {
  address: string;
  snapshot: Builder;
  dispose: () => void;
};
let selection: Selection | undefined;

export function pendingRecipient() {
  return selection;
}

export function cancelRecipient(expected = selection) {
  if (!selection || expected !== selection) return;
  const old = selection;
  selection = undefined;
  old.dispose();
}

export function stageRecipient(
  funding: Funding,
  address: string,
  snapshot: Builder,
  dispose: () => void,
) {
  cancelRecipient();
  selection = { ...funding, address, snapshot, dispose };
  return selection;
}

export function consumeRecipient({ account, network, walletId }: Funding) {
  const intent = selection;
  if (!intent) return;
  cancelRecipient(intent);
  const state = useTxBuilderStore.getState();
  if (
    intent.walletId !== walletId ||
    intent.network !== network ||
    intent.account !== account ||
    paymentProblem(intent.address, account, network) ||
    state.draft !== intent.snapshot.draft ||
    state.walletId !== intent.snapshot.walletId ||
    state.editingTxId !== intent.snapshot.editingTxId
  )
    return false;
  if (state.walletId !== walletId || state.draft.source.kind !== "multisig")
    state.resetDraft(walletId);
  state.addOutput({ address: intent.address });
  return true;
}
