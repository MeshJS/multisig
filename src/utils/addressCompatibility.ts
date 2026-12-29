import { resolvePaymentKeyHash, resolveStakeKeyHash } from "@meshsdk/core";
import { Address, HexBlob } from "@meshsdk/core-cst";

export type ResolvedKeyHash = {
  keyHash: string;
  type: "payment" | "staking";
};

/**
 * Some legacy Summon wallets use a staking keyhash as the payment credential.
 * Standard payment-key resolution fails on those addresses, so callers that
 * accept arbitrary signer inputs (import flow, validation) should reach for
 * this helper instead of `resolvePaymentKeyHash` directly.
 */
export function resolveKeyHash(address: string): ResolvedKeyHash {
  // Mesh can also return a hash for a reward address via the payment resolver.
  // Identify reward addresses first so their role is independent of encoding.
  const normalized = normalizeStakeAddress(address);
  if (/^stake(_test)?1/.test(normalized)) {
    return { keyHash: resolveStakeKeyHash(normalized), type: "staking" };
  }
  try {
    return { keyHash: resolvePaymentKeyHash(address), type: "payment" };
  } catch {
    return { keyHash: resolveStakeKeyHash(address), type: "staking" };
  }
}

export function tryResolveKeyHash(address: string): ResolvedKeyHash | null {
  try {
    return resolveKeyHash(address);
  } catch {
    return null;
  }
}

/**
 * Whether `address` is a well-formed, canonical bech32 Cardano address — a
 * payment (`addr`/`addr_test`) or reward (`stake`/`stake_test`) address.
 * CIP-8 sign-in accepts both kinds, so this deliberately does not narrow to
 * payment addresses.
 *
 * The prefix test comes first because other bech32 ids (pool1…, drep1…)
 * carry valid checksums too. Decoding catches typos and malformed payloads,
 * but `Address.fromBech32` does not check the prefix against the header
 * byte: `stake_test1…` wrapping a base-address payload, or `addr1…` wrapping
 * a testnet header, both decode. Re-encoding and comparing rejects those,
 * so one address has exactly one accepted spelling.
 */
export function isCardanoBech32Address(address: string): boolean {
  if (!/^(addr|addr_test|stake|stake_test)1/.test(address)) return false;
  try {
    return Address.fromBech32(address).toBech32() === address;
  } catch {
    return false;
  }
}

/**
 * CIP-30 wallets (notably mobile in-app browsers) return addresses from
 * getChangeAddress/getUsedAddresses/getRewardAddresses as hex-encoded CBOR
 * bytes rather than bech32. Bech32-only parsers such as `deserializeAddress`
 * throw "Invalid checksum" on that hex, so normalize to bech32 first. The
 * network id is taken from the address header byte, so no network parameter
 * is needed. Returns the input unchanged when it is already bech32 or cannot
 * be parsed as address bytes.
 */
export function normalizeAddressToBech32(address: string): string {
  if (/^(addr|addr_test|stake|stake_test)1/.test(address)) {
    return address;
  }
  if (address.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(address)) {
    try {
      return Address.fromBytes(HexBlob(address)).toBech32();
    } catch {
      // not address bytes; fall through
    }
  }
  return address;
}

/** Signer slots may also contain bare key hashes or empty placeholders.
 * Only decode a full reward address (header plus 28-byte credential). */
export function normalizeStakeAddress(address: string): string {
  return /^[ef][01][0-9a-f]{56}$/i.test(address)
    ? normalizeAddressToBech32(address)
    : address;
}
