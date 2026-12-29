import { Address, CredentialType } from "@meshsdk/core-cst";
import { normalizeAddressToBech32 } from "@/utils/addressCompatibility";
import type { Wallet } from "@/types/wallet";
import type { AddressLabeler } from "@/types/token-flow";
import type { WalletProfiles } from "@/hooks/useWalletProfiles";
import { canSaveSigner } from "@/lib/signerContact";

type Entry = { address: string; name: string };
type Book = Pick<
  Wallet,
  | "address"
  | "signersAddresses"
  | "signersDescriptions"
  | "verified"
  | "rawImportBodies"
>;

function paymentAddress(value: string) {
  if (!/^addr(_test)?1/.test(value)) return;
  try {
    const parsed = Address.fromBech32(value);
    if (parsed.toBech32() === value && parsed.getProps().paymentPart)
      return parsed;
  } catch {
    /* Unfinished manual input or legacy free text. */
  }
}

export function paymentProblem(
  value: string,
  account: string,
  network: number,
) {
  const payment = paymentAddress(value);
  if (!payment) return "Enter a valid Cardano payment address.";
  const current = normalizeAddressToBech32(account);
  const expected = network === 1 ? /^(addr|stake)1/ : /^(addr|stake)_test1/;
  if (Number(payment.getNetworkId()) !== network || !expected.test(current))
    return "Address and connected wallet must match the selected network.";
}

export function isScriptPayment(value: string) {
  return (
    paymentAddress(value)?.getProps().paymentPart?.type ===
    CredentialType.ScriptHash
  );
}

// This resolver is exclusively for local rendering. The single value passed
// back to a transaction builder is always the exact payment address.
export function recipientDirectory(
  wallet: Book | undefined,
  shared: Entry[],
  personal: Entry[],
  profiles: WalletProfiles | undefined,
  account: string,
  network: number,
) {
  const contacts = new Map(shared.map((c) => [c.address, c.name.trim()]));
  const mine = new Map(personal.map((c) => [c.address, c.name.trim()]));
  const signers = new Map<string, number>();
  const accepted = new Set(wallet?.verified);
  const profileName = (address: string) =>
    accepted.has(address)
      ? profiles?.[address]?.displayName?.trim()
      : undefined;
  const role = (i: number) => wallet?.signersDescriptions?.[i]?.trim();
  wallet?.signersAddresses.forEach((address, i) => {
    if (!address || signers.has(address)) return;
    signers.set(address, i);
  });
  const labelAddress: AddressLabeler = (address) => {
    if (address && address === wallet?.address)
      return { type: "self", label: "Self (Multisig)" };
    const index = signers.get(address);
    const description = index !== undefined ? role(index) : undefined;
    const group = contacts.get(address);
    const own = mine.get(address);
    const profile = index !== undefined ? profileName(address) : undefined;
    const script = isScriptPayment(address);
    const parts: string[] = [];
    if (description) parts.push(description);
    else {
      if (group) parts.push(group, "Wallet Contacts");
      else if (own) parts.push(own, "My Contacts");
      else if (profile) parts.push(profile, "Profile");
      if (index !== undefined) parts.push(`Signer ${index + 1}`);
    }
    if (script) parts.push("Script address");
    return {
      label: parts.join(" · "),
      type:
        index !== undefined
          ? "signer"
          : script
            ? "script"
            : group || own
              ? "contact"
              : "unknown",
    };
  };
  // Only validate the whole address book when the picker is actually open.
  const getGroups = () => {
    const signerEntries: Entry[] = [];
    for (const [address, i] of signers) {
      if (
        !canSaveSigner(
          address,
          account,
          accepted.has(address),
          wallet?.rawImportBodies,
        )
      )
        continue;
      const name = role(i) || `Signer ${i + 1}`;
      const profile = profileName(address);
      signerEntries.push({
        address,
        name: profile ? name + " · Profile · " + profile : name,
      });
    }
    return [
      { title: "Signers", entries: signerEntries },
      { title: "Wallet Contacts", entries: shared },
      { title: "My Contacts", entries: personal },
    ].map(({ title, entries }) => ({
      title,
      entries: entries.map(({ address, name }) => ({
        address,
        name,
        problem: paymentProblem(address, account, network),
        script: isScriptPayment(address),
      })),
    }));
  };
  return {
    getGroups,
    labelAddress,
    hasPersonal: (address: string) => mine.has(address),
  };
}
