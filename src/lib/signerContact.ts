import { Address, AddressType } from "@meshsdk/core-cst";
import type { RawImportBodies } from "@/types/wallet";
import { normalizeAddressToBech32 } from "@/utils/addressCompatibility";

export function canSaveSigner(
  address: string,
  account: string,
  verified: boolean,
  imported?: RawImportBodies | null,
): boolean {
  if (!/^addr(_test)?1/.test(address)) return false;
  try {
    const payment = Address.fromBech32(address);
    if (payment.toBech32() !== address) return false;
    const connected = Address.fromBech32(normalizeAddressToBech32(account));
    if (payment.getNetworkId() !== connected.getNetworkId()) return false;
    switch (payment.getType()) {
      case AddressType.BasePaymentKeyStakeKey:
      case AddressType.BasePaymentKeyStakeScript:
      case AddressType.PointerKey:
        return true;
      case AddressType.EnterpriseKey: {
        // Discovery can turn an unknown key hash into an enterprise address.
        // Older imports do not record which slots were derived. Require
        // confirmation for these ambiguous slots rather than guessing.
        const source = imported?.provenance;
        if (!imported?.lockedSigners && !source) return true;
        return (
          verified ||
          address === account ||
          (!!source &&
            "verifiedSigner" in source &&
            source.verifiedSigner === address)
        );
      }
      default:
        return false;
    }
  } catch {
    return false;
  }
}
