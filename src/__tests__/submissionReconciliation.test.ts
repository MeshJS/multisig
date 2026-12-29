import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { PrismaClient, Transaction } from "@prisma/client";
import { resolveTxHash } from "@meshsdk/core-cst";
import { csl } from "@meshsdk/core-csl";
import { reconcileSubmissions } from "@/lib/server/koios/reconciliation";
import { submissionState } from "@/lib/koios/transactions";
import { signAndCheckSubmission } from "../../scripts/ci/scenarios/flows/signingFlow";
import { transaction } from "./fixtures/tx-risk";

const cbor = transaction();
const hash = resolveTxHash(cbor);
const unknown = {
  submissionStatus: "unknown",
  expectedTxHash: hash,
  submissionError: "Timeout",
};
const snapshot = { multisig: { ...unknown, witnesses: ["saved"] }, inputs: [] };
const pending: Transaction = {
  id: "tx1",
  walletId: "w1",
  state: 0,
  txHash: null,
  txCbor: cbor,
  description: null,
  signedAddresses: ["addr_test1signer"],
  rejectedAddresses: [],
  createdAt: new Date(),
  updatedAt: new Date(),
  txJson: JSON.stringify(snapshot),
};
const row = {
  tx_hash: hash,
  block_hash: "ab".repeat(32),
  block_height: 42,
  cbor,
};
const updateMany = jest.fn<(args: unknown) => Promise<{ count: number }>>();
const paid = jest.fn<(args: unknown) => Promise<{ count: number }>>();
const db = {
  transaction: { updateMany },
  taskPayout: { updateMany: paid },
} as unknown as PrismaClient;
const original = global.fetch;
const fetchMock = jest.fn<typeof fetch>();
const check = (tx = pending) =>
  reconcileSubmissions(db, [tx], pending.signedAddresses);
beforeEach(() => {
  global.fetch = fetchMock.mockReset();
  updateMany.mockReset().mockResolvedValue({ count: 1 });
  paid.mockReset().mockResolvedValue({ count: 1 });
});
afterEach(() => {
  global.fetch = original;
  jest.useRealTimers();
});

describe("Koios submission reconciliation", () => {
  it("keeps a missing transaction pending, then records the verified hash and payout once", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([row]));
    expect(await check()).toEqual([pending]);
    expect(updateMany).not.toHaveBeenCalled();
    const [confirmed] = await check();
    expect(confirmed).toMatchObject({ state: 1, txHash: hash });
    expect(JSON.parse(confirmed!.txJson)).toMatchObject({
      multisig: {
        state: 1,
        submitted: true,
        submissionError: null,
        witnesses: ["saved"],
      },
    });
    await check(confirmed);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          state: 0,
          walletId: "w1",
          txCbor: cbor,
          txJson: pending.txJson,
        }),
      }),
    );
    expect(paid).toHaveBeenCalledTimes(1);
    expect(paid).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ txHash: hash }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url] of fetchMock.mock.calls)
      expect(url).toMatch(
        /^https:\/\/preprod\.koios\.rest\/api\/v1\/tx_cbor\?/,
      );
  });

  it.each(
    [
      [{ ...row, tx_hash: "cc".repeat(32) }],
      [{ ...row, cbor: transaction({ network: 1 }) }],
      [{ ...row, block_hash: undefined }],
      [{ ...row, valid_contract: false }],
      [row, row],
    ].map((rows) => ({ rows })),
  )(
    "requires consistent block, hash and validity evidence ($#)",
    async ({ rows }) => {
      fetchMock.mockResolvedValueOnce(Response.json(rows));
      expect(await check()).toEqual([pending]);
      expect(updateMany).not.toHaveBeenCalled();
      expect(paid).not.toHaveBeenCalled();
    },
  );

  it("reserves the transaction on provider failure and does not overwrite a concurrent change", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json([row]));
    expect(await check()).toEqual([pending]);
    expect(updateMany).not.toHaveBeenCalled();
    updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await check()).toEqual([pending]);
    expect(paid).not.toHaveBeenCalled();
  });

  it("never treats an on-chain script failure as a successful payout", async () => {
    const failed = csl.Transaction.from_hex(cbor);
    failed.set_is_valid(false);
    fetchMock.mockResolvedValueOnce(
      Response.json([{ ...row, cbor: failed.to_hex() }]),
    );
    const [result] = await check();
    expect(result?.state).toBe(0);
    expect(submissionState(result!.txJson).status).toBe("rejected");
    expect(paid).not.toHaveBeenCalled();
  });

  it("ignores a claimed submission hash that differs from the stored body", async () => {
    await check({ ...pending, txCbor: transaction({ network: 1 }) });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("CI signature submission", () => {
  const sign = () =>
    signAndCheckSubmission({
      url: "https://app.example/api/v1/signTransaction",
      token: "test",
      txCbor: cbor,
      body: {
        address: "signer",
        walletId: "w1",
        transactionId: "tx1",
        broadcast: true,
      },
    });
  it("polls after an uncertain 502 without posting the signature twice", async () => {
    jest.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json(unknown, { status: 502 }))
      .mockResolvedValueOnce(Response.json(unknown))
      .mockResolvedValueOnce(Response.json({ submitted: true, txHash: hash }));
    const result = sign();
    await jest.advanceTimersByTimeAsync(10001);
    expect((await result).data.txHash).toBe(hash);
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "POST",
      "GET",
      "GET",
    ]);
  });
  it("queries status on a lost response and refuses a different hash", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(
        Response.json({ submitted: true, txHash: "ff".repeat(32) }),
      );
    await expect(sign()).rejects.toThrow(/hash mismatch/);
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "POST",
      "GET",
    ]);
  });
  it("preserves a definitive rejection without polling", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ submissionError: "Rejected" }, { status: 502 }),
    );
    expect((await sign()).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("stops waiting without declaring success when Koios never confirms the transaction", async () => {
    jest.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json(unknown, { status: 502 }))
      .mockImplementation(async () => Response.json(unknown));
    const result = expect(sign()).rejects.toThrow(/still unconfirmed/);
    await jest.advanceTimersByTimeAsync(360_000);
    await result;
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });
});
