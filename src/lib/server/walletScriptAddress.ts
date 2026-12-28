import type { Wallet as DbWallet } from "@prisma/client";
import { buildWallet } from "@/utils/common";
import { addressToNetwork } from "@/utils/multisigSDK";
import { type DbWalletWithLegacy } from "@/types/wallet";

export function resolveServerWallet(
  wallet: DbWalletWithLegacy,
  fallbackAddress: string,
) {
  const signer = wallet.signersAddresses.find((a) =>
    /^(addr|stake)(_test)?1/.test(a),
  );
  return buildWallet(wallet, addressToNetwork(signer ?? fallbackAddress));
}

export function resolveWalletScriptAddress(
  wallet: DbWalletWithLegacy,
  fallbackAddress: string,
): string {
  return resolveServerWallet(wallet, fallbackAddress).address;
}

export function resolveWalletScriptAddressSafe(
  wallet: DbWallet,
  fallbackAddress: string,
): { address: string } | { error: string } {
  try {
    return {
      address: resolveWalletScriptAddress(
        wallet as DbWalletWithLegacy,
        fallbackAddress,
      ),
    };
  } catch (e) {
    return {
      error:
        e instanceof Error
          ? e.message
          : "Wallet script address resolution failed",
    };
  }
}
