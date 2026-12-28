import type { RawImportBodies } from "@/types/wallet";
import type { Prisma } from "@prisma/client";
import { normalizeStakeAddress } from "./addressCompatibility";

type StoredWallet = { rawImportBodies?: unknown; signersStakeKeys: string[] };

export function paymentScriptMode(wallet: StoredWallet) {
  const raw = wallet.rawImportBodies as RawImportBodies | null;
  if (
    raw?.paymentScriptMode === "stored" ||
    raw?.paymentScriptMode === "sorted"
  )
    return raw.paymentScriptMode;
  if (
    raw?.provenance?.origin === "cbor" ||
    raw?.provenance?.origin === "cip146-discovery"
  )
    return "stored";
  return undefined;
}

export function copyWalletMetadata(wallet: StoredWallet) {
  const raw = wallet.rawImportBodies;
  return (
    raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {}
  ) as Prisma.JsonObject & RawImportBodies;
}

// Before hex decoding was supported, those keys were skipped. Preserve the
// address that release derived until the wallet explicitly switches.
export function usesPaymentAddress(wallet: StoredWallet) {
  const raw = wallet.rawImportBodies as RawImportBodies | null;
  return (
    !raw?.multisig &&
    (raw?.paymentOnly === true ||
      wallet.signersStakeKeys?.some(
        (key) => normalizeStakeAddress(key) !== key,
      ))
  );
}

// Votes are local to one wallet instance and must never be imported.
// Capture the old address choice before normalizing any legacy keys.
export function portableMetadata(wallet: StoredWallet) {
  const raw = wallet.rawImportBodies as RawImportBodies | null;
  const paymentOnly = usesPaymentAddress(wallet);
  const mode = paymentScriptMode(wallet);
  if (!paymentOnly && !raw?.stakingUpgrade && !mode) return raw ?? null;
  const copy = { ...raw };
  delete copy.stakingUpgrade;
  if (mode) copy.paymentScriptMode = mode;
  if (paymentOnly) copy.paymentOnly = true;
  return copy;
}

export function requiredApprovals(wallet: {
  type: string;
  signersAddresses: string[];
  numRequiredSigners: number | null;
}) {
  return wallet.type === "all"
    ? wallet.signersAddresses.length
    : wallet.type === "any"
      ? 1
      : (wallet.numRequiredSigners ?? 0);
}

/** Transfer files need the credentials, never the signers' pending votes or personal metadata. */
export function transferMetadata(wallet: StoredWallet) {
  const raw = portableMetadata(wallet);
  const multi = raw?.multisig;
  if (multi) {
    if (!multi.address || !multi.payment_script)
      throw new Error("Missing Summon address or script");
    return {
      multisig: {
        address: multi.address,
        payment_script: multi.payment_script,
        ...(multi.stake_script ? { stake_script: multi.stake_script } : {}),
      },
    };
  }
  return {
    ...(raw?.paymentOnly ? { paymentOnly: true } : {}),
    ...(raw?.paymentScriptMode
      ? { paymentScriptMode: raw.paymentScriptMode }
      : {}),
    ...(raw?.upgradedFromPayment ? { upgradedFromPayment: true } : {}),
  };
}
