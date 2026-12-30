/**
 * What the transaction card does when `transaction.updateTransaction` answers
 * CONFLICT: the row changed between the card reading it and writing it back
 * (another signer, or a status poll reconciling a submission).
 *
 * A plain signature or rejection is safe to drop: the signer refreshes and
 * acts on the current row. A write that records a broadcast is not — the
 * transaction is already on its way to the chain, and dropping the record
 * would leave the row pending with spent inputs. That write is retried once
 * through the existing "submission outcome unknown" path: the server checks
 * that the submitted body matches the stored one, and the pending-transaction
 * poll then confirms it against the chain instead of trusting the client.
 */
type UpdateInput = {
  state: number;
  txHash?: string;
  uncertainHash?: string;
};

export function isConflictError(error: unknown): boolean {
  const data = (error as { data?: { code?: unknown } } | null)?.data;
  return data?.code === "CONFLICT";
}

/** The retry for a lost broadcast record, or null when there is nothing to retry. */
export function submissionRecordAfterConflict<T extends UpdateInput>(
  input: T,
): T | null {
  if (input.state !== 1 || !input.txHash || input.uncertainHash) return null;
  const { txHash, ...rest } = input;
  return { ...rest, state: 0, uncertainHash: txHash } as T;
}
