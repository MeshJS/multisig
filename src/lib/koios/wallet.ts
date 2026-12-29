import { bech32 } from "@scure/base";
import { z } from "zod";
import { isPaymentAddress, transactionHash } from "./contracts";

const network = z.union([z.literal(0), z.literal(1)]);
const page = z.number().int().positive().max(10000);
const count = z.number().int().positive().max(100);
const stake = z.string().max(64);
export const assetUnit = z
  .string()
  .regex(/^[a-f\d]{56}(?:[a-f\d]{2}){0,32}$/i)
  .toLowerCase();

function credential(value: string, prefix: string, size: number) {
  const data = bech32.decodeUnsafe(value, 120);
  if (!data || data.prefix !== prefix) return;
  const bytes = bech32.fromWordsUnsafe(data.words);
  return bytes?.length === size ? bytes : undefined;
}

export const walletRequest = z
  .discriminatedUnion("operation", [
    z
      .object({
        network,
        operation: z.literal("history"),
        address: z.string().max(120),
        page,
        count,
        order: z.enum(["asc", "desc"]),
      })
      .strict(),
    z
      .object({
        network,
        operation: z.literal("transaction"),
        hash: transactionHash,
      })
      .strict(),
    z
      .object({ network, operation: z.literal("utxos"), hash: transactionHash })
      .strict(),
    z.object({ network, operation: z.literal("account"), stake }).strict(),
    z.object({ network, operation: z.literal("addresses"), stake }).strict(),
    z
      .object({ network, operation: z.literal("asset"), unit: assetUnit })
      .strict(),
    z
      .object({ network, operation: z.literal("handle"), unit: assetUnit })
      .strict(),
    z.object({ network, operation: z.literal("pools"), page, count }).strict(),
    z
      .object({
        network,
        operation: z.literal("poolMetadata"),
        pool: z
          .string()
          .max(64)
          .refine((p) => !!credential(p, "pool", 28)),
      })
      .strict(),
  ])
  .refine((r) => {
    if ("stake" in r) {
      const header = credential(
        r.stake,
        r.network ? "stake" : "stake_test",
        29,
      )?.[0];
      return header === 224 + r.network || header === 240 + r.network;
    }
    if (r.operation === "handle")
      return r.network === 1 && r.unit.startsWith(HANDLE_POLICY);
    return r.operation !== "history" || isPaymentAddress(r.address, r.network);
  });
export type WalletRequest = z.infer<typeof walletRequest>;
export const HANDLE_POLICY =
  "f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a";
