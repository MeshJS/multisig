import { z } from "zod";
import {
  createReader,
  KoiosError,
  outputIndex,
  transactionHash,
} from "./contracts";

const outputs = z.array(
  z.object({
    input: z.object({ txHash: transactionHash, outputIndex }),
    output: z.object({
      address: z.string(),
      amount: z
        .array(
          z.object({ unit: z.string(), quantity: z.string().regex(/^\d+$/) }),
        )
        .min(1),
      dataHash: transactionHash.optional(),
      plutusData: z.string().optional(),
      scriptHash: z.string().optional(),
      scriptRef: z.string().optional(),
    }),
  }),
);

/** Browser-only reader. Server handlers and scripts use server/koios/reader directly. */
export function getBrowserKoiosReader(network: number, order?: "desc") {
  return createReader(network, async (request) => {
    const response = await fetch("/api/koios", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(
        request.operation === "addressUTxOs" ? { ...request, order } : request,
      ),
    });
    if (!response.ok) throw KoiosError.fromResponse(response);
    const rows = outputs.safeParse(await response.json());
    if (!rows.success) throw new KoiosError(502, "Invalid chain response");
    return rows.data;
  });
}
