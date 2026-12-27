import type { IEvaluator, IFetcher, ISubmitter, UTxO } from "@meshsdk/core";
import { bech32 } from "@scure/base";
import { z } from "zod";

export type Network = 0 | 1;
export type KoiosReader = Pick<IFetcher, "fetchAddressUTxOs" | "fetchUTxOs"> & {
  readonly cacheNamespace: "koios-v1";
  readonly network: Network;
};

// Phase 2 implements these separately. A reader cannot be passed off as a submitter.
export type KoiosTransactionProvider = KoiosReader &
  Pick<IFetcher, "fetchCostModels"> &
  IEvaluator &
  ISubmitter & {
    fetchProtocolParameters(
      epoch?: number,
    ): ReturnType<IFetcher["fetchProtocolParameters"]>;
  };

export function isPaymentAddress(address: string, network: Network): boolean {
  try {
    const decoded = bech32.decodeUnsafe(address, 120);
    if (!decoded) return false;
    const { prefix, words } = decoded;
    if (prefix !== (network === 0 ? "addr_test" : "addr")) return false;
    const bytes = bech32.fromWords(words);
    const header = bytes[0];
    if (header === undefined || (header & 15) !== network) return false;
    const kind = header >> 4;
    if (kind <= 3) return bytes.length === 57;
    if (kind === 6 || kind === 7) return bytes.length === 29;
    // Pointer addresses append three variable-length unsigned integers.
    return (
      (kind === 4 || kind === 5) &&
      bytes.length >= 32 &&
      bytes.slice(29).filter((b) => b < 128).length === 3 &&
      bytes.at(-1)! < 128
    );
  } catch {
    return false;
  }
}

const network = z.union([z.literal(0), z.literal(1)]);
export const transactionHash = z
  .string()
  .regex(/^[\da-f]{64}$/i)
  .toLowerCase();
export const outputIndex = z.number().int().min(0).max(65535);

export const readRequest = z
  .discriminatedUnion("operation", [
    z
      .object({
        operation: z.literal("addressUTxOs"),
        network,
        address: z.string().max(120),
        order: z.literal("desc").optional(),
        asset: z
          .string()
          .regex(/^(?:lovelace|[\da-f]{56}(?:[\da-f]{2}){0,32})$/i)
          .toLowerCase()
          .optional(),
      })
      .strict(),
    z
      .object({
        operation: z.literal("txOutputs"),
        network,
        hash: transactionHash,
        index: outputIndex.optional(),
      })
      .strict(),
  ])
  .refine(
    (r) =>
      r.operation !== "addressUTxOs" || isPaymentAddress(r.address, r.network),
  );

export type ReadRequest = z.infer<typeof readRequest>;
export type ReadOperation = (request: ReadRequest) => Promise<UTxO[]>;

export class KoiosError extends Error {
  static fromResponse(response: Response) {
    const header = response.headers?.get("retry-after");
    let delay: number | undefined;
    if (header) {
      const ms = /^\d+$/.test(header)
        ? Number(header) * 1000
        : Date.parse(header) - Date.now();
      if (Number.isFinite(ms)) delay = Math.max(0, ms);
    }
    return new KoiosError(response.status, undefined, delay);
  }

  constructor(
    public readonly status: number,
    message = `Koios responded ${status}`,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "KoiosError";
  }
}

export function isKoiosNotFound(error: unknown): boolean {
  return error instanceof KoiosError && error.status === 404;
}

export function createReader(
  networkId: number,
  read: ReadOperation,
): KoiosReader {
  const id = network.parse(networkId);
  return {
    cacheNamespace: "koios-v1",
    network: id,
    fetchAddressUTxOs: async (address, asset) =>
      read(
        readRequest.parse({
          operation: "addressUTxOs",
          network: id,
          address,
          asset,
        }),
      ),
    fetchUTxOs: async (hash, index) =>
      read(
        readRequest.parse({ operation: "txOutputs", network: id, hash, index }),
      ),
  };
}
