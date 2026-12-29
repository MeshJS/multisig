import { z } from "zod";
import type { Protocol, IEvaluator } from "@meshsdk/core";
import { isPaymentAddress, outputIndex, transactionHash } from "./contracts";

const integer = z.number().int().safe().nonnegative();
const positive = integer.positive();
const decimal = z.string().regex(/^[1-9]\d*$/);
const cost = z.number().int().min(-2147483648).max(2147483647);
export const models = z.object({
  PlutusV1: z.array(cost).min(166),
  PlutusV2: z.array(cost).min(175),
  PlutusV3: z.array(cost).min(251),
});
const protocol = z.object({
  epoch: integer,
  minFeeA: positive,
  minFeeB: positive,
  maxBlockSize: positive,
  maxTxSize: positive,
  maxBlockHeaderSize: positive,
  keyDeposit: positive,
  poolDeposit: positive,
  decentralisation: integer,
  minPoolCost: decimal,
  priceMem: z.number().positive(),
  priceStep: z.number().positive(),
  maxTxExMem: decimal,
  maxTxExSteps: decimal,
  maxBlockExMem: decimal,
  maxBlockExSteps: decimal,
  maxValSize: positive,
  collateralPercent: positive,
  maxCollateralInputs: positive,
  coinsPerUtxoSize: positive,
  minFeeRefScriptCostPerByte: z.number().positive(),
}) satisfies z.ZodType<Protocol>;
export const snapshot = z.object({ protocol, models });
export type Snapshot = z.infer<typeof snapshot>;
export function meshModels(s: Snapshot): [number[], number[], number[]] {
  return [
    s.models.PlutusV1.slice(),
    s.models.PlutusV2.slice(),
    s.models.PlutusV3.slice(),
  ];
}

export const cborHex = z
  .string()
  .max(65536)
  .regex(/^(?:[a-f\d]{2})+$/i);
const network = z.union([z.literal(0), z.literal(1)]);
const additional = z.object({
  input: z.object({ txHash: transactionHash, outputIndex }),
  output: z.object({
    address: z.string().max(120),
    amount: z
      .array(
        z.object({
          unit: z
            .string()
            .regex(/^(?:lovelace|[a-f\d]{56}(?:[a-f\d]{2}){0,32})$/),
          quantity: decimal.max(20),
        }),
      )
      .min(1),
    dataHash: transactionHash.optional(),
    plutusData: cborHex.optional(),
    scriptRef: cborHex.optional(),
    scriptHash: z
      .string()
      .regex(/^[a-f\d]{56}$/)
      .optional(),
  }),
});
export const evaluation = z
  .object({
    operation: z.literal("evaluate"),
    network,
    tx: cborHex,
    utxos: z.array(additional).max(455),
    txs: z.array(cborHex).max(16),
  })
  .strict()
  .refine((r) =>
    r.utxos.every((u) => isPaymentAddress(u.output.address, r.network)),
  );
export const transactionRequestSchema = z.union([
  evaluation,
  z.object({ operation: z.literal("parameters"), network }).strict(),
  z.object({ operation: z.literal("submit"), network, tx: cborHex }).strict(),
]);
export const actions = z.array(
  z.object({
    index: integer,
    tag: z.enum(["SPEND", "MINT", "CERT", "REWARD", "VOTE", "PROPOSE"]),
    budget: z.object({ mem: integer, steps: integer }),
  }),
) satisfies z.ZodType<Awaited<ReturnType<IEvaluator["evaluateTx"]>>>;
export class LedgerRejection extends Error {}
type SubmissionSnapshot = {
  multisig?: {
    submissionStatus?: string;
    submissionError?: string | null;
    expectedTxHash?: string;
  };
};

// Prior versions only stored the text of SubmissionUnknown.
const legacyUnknown = /^Submission outcome unknown\. Check transaction ([a-f0-9]{64}) on chain before trying again\.$/i;

export function submissionState(txJson: string) {
  if (!txJson?.includes("submission")) return { status: "pending" } as const;
  try {
    const { multisig } = JSON.parse(txJson) as SubmissionSnapshot;
    const expected = multisig?.submissionStatus === "unknown"
      ? multisig.expectedTxHash
      : legacyUnknown.exec(multisig?.submissionError ?? "")?.[1];
    if (expected) {
      const hash = transactionHash.safeParse(expected);
      if (hash.success) return { status: "unknown", hash: hash.data } as const;
    }
    if (multisig?.submissionStatus === "rejected") return { status: "rejected" } as const;
  } catch {
    // Older transactions need not have a multisig snapshot.
  }
  return { status: "pending" } as const;
}

export class SubmissionUnknown extends Error {
  constructor(readonly hash: string) {
    super(
      "Submission outcome unknown. Check transaction " +
        hash +
        " on chain before trying again.",
    );
  }
}
