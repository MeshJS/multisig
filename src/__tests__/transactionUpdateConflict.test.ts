import { describe, expect, it } from "@jest/globals";
import {
  isConflictError,
  submissionRecordAfterConflict,
} from "@/utils/transactionUpdateConflict";

const HASH = "ab".repeat(32);
const base = {
  transactionId: "tx-1",
  signedAddresses: ["addr_a"],
  rejectedAddresses: [],
  txCbor: "84a4",
};

describe("isConflictError", () => {
  it("recognises a tRPC CONFLICT", () => {
    expect(isConflictError({ data: { code: "CONFLICT" } })).toBe(true);
  });

  it.each([
    ["another tRPC code", { data: { code: "BAD_REQUEST" } }],
    ["a plain Error", new Error("CONFLICT")],
    ["null", null],
    ["undefined", undefined],
  ])("ignores %s", (_label, error) => {
    expect(isConflictError(error)).toBe(false);
  });
});

describe("submissionRecordAfterConflict", () => {
  it("retries a broadcast record as an unconfirmed submission of the same hash", () => {
    expect(submissionRecordAfterConflict({ ...base, state: 1, txHash: HASH })).toEqual({
      ...base,
      state: 0,
      uncertainHash: HASH,
    });
  });

  it("drops a plain signature: the signer acts on the refreshed row instead", () => {
    expect(submissionRecordAfterConflict({ ...base, state: 0 })).toBeNull();
  });

  it("does not retry a submission without a hash", () => {
    expect(submissionRecordAfterConflict({ ...base, state: 1 })).toBeNull();
  });

  it("retries at most once: an unconfirmed-submission write is not retried again", () => {
    expect(
      submissionRecordAfterConflict({ ...base, state: 0, uncertainHash: HASH }),
    ).toBeNull();
  });
});
