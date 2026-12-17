import { TRPCError } from "@trpc/server";
import { z } from "zod";

export const contactFields = z.object({
  name: z.string().trim().min(1, "Name is required").max(128),
  address: z.string().trim().min(1, "Address is required").max(512),
  description: z
    .string()
    .trim()
    .max(1000)
    .transform((s) => s || null)
    .nullish(),
});

export const contactChanges = contactFields
  .partial()
  .extend({ id: z.string().min(1) });

// Only load the transaction and address parsers for a new or changed address.
// Existing free-text entries remain readable and can be corrected in place.
export async function validateContactAddress(address: string, account: string) {
  const { isValidPaymentAddress, isMainnetAddress } =
    await import("@/lib/tx-draft/validate");
  const { isCardanoBech32Address, normalizeAddressToBech32 } =
    await import("@/utils/addressCompatibility");
  if (!isCardanoBech32Address(address) || !isValidPaymentAddress(address)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enter a valid Cardano payment address",
    });
  }
  // The deployment can switch networks. Use the authorised account, not a client flag.
  const accountAddress = normalizeAddressToBech32(account);
  const mainnet = /^(addr|stake)1/.test(accountAddress);
  const testnet = /^(addr|stake)_test1/.test(accountAddress);
  if ((!mainnet && !testnet) || isMainnetAddress(address) !== mainnet) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Address must match the connected network",
    });
  }
}

// Let the database arbitrate concurrent writes. Never upsert over another label.
export async function contactWrite<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "P2002") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Address already saved in this book",
        });
      }
      if (error.code === "P2025") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Contact not found",
        });
      }
    }
    throw error;
  }
}
