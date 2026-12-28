import { resolveTxHash } from "@meshsdk/core-cst";
import type { Network } from "../../koios/contracts";
import {
  cborHex,
  LedgerRejection,
  SubmissionUnknown,
} from "../../koios/transactions";
import { getKoiosReader } from "./reader";
import { transactionRequest } from "./transport";

export function getKoiosSubmitter(network: number) {
  const reader = getKoiosReader(network);
  return {
    ...reader,
    submitTx: (tx: string) => submitOnce(reader.network, tx),
  };
}

export async function submitOnce(network: Network, tx: string) {
  const expected = resolveTxHash(cborHex.parse(tx));
  try {
    const { status, text } = await transactionRequest(network, {
      endpoint: "submittx",
      cbor: tx,
    });
    if (
      status === 202 &&
      /^(?:[a-f\d]{64}|"[a-f\d]{64}")$/i.test(text.trim()) &&
      text.trim().replaceAll('"', "").toLowerCase() === expected
    )
      return expected;
    // Only a definite node rejection permits witness repair. Gateway errors
    // and bare HTTP error codes cannot establish what reached the node.
    if (
      (status === 400 || status === 422) &&
      /TxValidationError|ApplyTxError|ShelleyTxValidationError|MissingScriptWitnessesUTXOW|InvalidWitnessesUTXOW|PPViewHashesDontMatch|BadInputsUTxO|ValueNotConservedUTxO/i.test(
        text,
      )
    )
      throw new LedgerRejection(text.slice(0, 4096));
  } catch (error) {
    if (error instanceof LedgerRejection) throw error;
  }
  throw new SubmissionUnknown(expected);
}
