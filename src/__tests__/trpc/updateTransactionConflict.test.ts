import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { resolveTxHash } from "@meshsdk/core-cst";

import { realTestAddresses } from "../testUtils";
import { transaction as fixtureTx } from "../fixtures/tx-risk";
import { submissionRecordAfterConflict } from "@/utils/transactionUpdateConflict";
import { submissionState } from "@/lib/koios/transactions";
import { cleanupFixtures, seedWallet } from "./fixtures";
import { makeWalletCtx } from "./helpers";

/**
 * transaction.updateTransaction only writes over the row it read (the
 * `updatedAt` guard). These specs pin what a signer sees when they lose that
 * race against a real Postgres: a CONFLICT instead of a 500, the winner's
 * write intact, and — for a write that records a broadcast — a working retry
 * through the "submission outcome unknown" path the card falls back to.
 */

jest.mock("superjson", () => ({
  __esModule: true,
  default: {
    serialize: (value: unknown) => value,
    deserialize: (value: unknown) => value,
  },
}));

jest.mock("@/server/auth", () => ({
  __esModule: true,
  getServerAuthSession: jest.fn(),
}));

const HAVE_DB = !!process.env.DATABASE_URL;
const describeWithDb = HAVE_DB ? describe : describe.skip;

let createCaller: typeof import("@/server/api/root").createCaller;
let db: typeof import("@/server/db").db;
let walletId: string | undefined;

const SIGNER = realTestAddresses.address1;
const OTHER_SIGNER = realTestAddresses.address2;
const CBOR = fixtureTx();
const HASH = resolveTxHash(CBOR);

describeWithDb("transaction.updateTransaction when the row changed underneath", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
  });

  afterEach(async () => {
    if (walletId) {
      await cleanupFixtures(db, { walletId });
      walletId = undefined;
    }
  });

  async function seed() {
    ({ walletId } = await seedWallet(db, SIGNER, [OTHER_SIGNER]));
    const tx = await db.transaction.create({
      data: {
        walletId: walletId!,
        txJson: JSON.stringify({ multisig: { state: 0 } }),
        txCbor: CBOR,
        signedAddresses: [],
        rejectedAddresses: [],
        state: 0,
      },
    });
    return { tx, caller: createCaller(makeWalletCtx(SIGNER, db) as any) };
  }

  // A caller whose first read of the row is followed by another signer's
  // write, before the router's own update runs — the window a real race
  // opens. (Prisma's model delegates cannot be spied on, so the client is
  // wrapped instead.)
  function callerLosingRace(transactionId: string) {
    let raced = false;
    const transaction = new Proxy(db.transaction, {
      get(target, prop, receiver) {
        if (prop !== "findUnique" || raced) return Reflect.get(target, prop, receiver);
        return async (args: Parameters<typeof db.transaction.findUnique>[0]) => {
          raced = true;
          const row = await db.transaction.findUnique(args);
          await db.transaction.update({
            where: { id: transactionId },
            data: { signedAddresses: [OTHER_SIGNER] },
          });
          return row;
        };
      },
    });
    const racingDb = new Proxy(db, {
      get(target, prop, receiver) {
        return prop === "transaction" ? transaction : Reflect.get(target, prop, receiver);
      },
    });
    return createCaller(makeWalletCtx(SIGNER, racingDb) as any);
  }

  it("records a signature when nobody wrote in between", async () => {
    const { tx, caller } = await seed();

    const updated = await caller.transaction.updateTransaction({
      transactionId: tx.id,
      signedAddresses: [SIGNER],
      rejectedAddresses: [],
      txCbor: CBOR,
      state: 0,
    });

    expect(updated.signedAddresses).toEqual([SIGNER]);
  });

  it("answers CONFLICT, not a 500, and keeps the other signer's write", async () => {
    const { tx } = await seed();
    const caller = callerLosingRace(tx.id);

    const attempt = caller.transaction.updateTransaction({
      transactionId: tx.id,
      signedAddresses: [SIGNER],
      rejectedAddresses: [],
      txCbor: CBOR,
      state: 0,
    });

    await expect(attempt).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/changed while you were signing/),
    });
    const row = await db.transaction.findUniqueOrThrow({ where: { id: tx.id } });
    expect(row.signedAddresses).toEqual([OTHER_SIGNER]);
  });

  it("does not leak Prisma's error text to the signer", async () => {
    const { tx } = await seed();
    const caller = callerLosingRace(tx.id);

    const error = await caller.transaction
      .updateTransaction({
        transactionId: tx.id,
        signedAddresses: [SIGNER],
        rejectedAddresses: [],
        txCbor: CBOR,
        state: 0,
      })
      .then(
        () => new Error("expected a CONFLICT"),
        (e: unknown) => e as Error,
      );

    expect(error.message).not.toMatch(/prisma|invocation|Record to update not found/i);
  });

  it("keeps a lost broadcast record as an unconfirmed submission on retry", async () => {
    const { tx } = await seed();
    const caller = callerLosingRace(tx.id);
    const submission = {
      transactionId: tx.id,
      signedAddresses: [SIGNER],
      rejectedAddresses: [],
      txCbor: CBOR,
      state: 1,
      txHash: HASH,
    };

    await expect(caller.transaction.updateTransaction(submission)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    // The card's fallback, sent as the card would send it, as a new request.
    const retry = submissionRecordAfterConflict(submission);
    expect(retry).not.toBeNull();
    await createCaller(makeWalletCtx(SIGNER, db) as any).transaction.updateTransaction(retry!);

    const row = await db.transaction.findUniqueOrThrow({ where: { id: tx.id } });
    // Not trusted as submitted: the pending poll confirms it against the chain.
    expect(row.state).toBe(0);
    expect(row.txHash).toBeNull();
    expect(submissionState(row.txJson)).toEqual({ status: "unknown", hash: HASH });
    // The retry's lists were built before the other signer wrote: merged,
    // not written over.
    expect(row.signedAddresses).toEqual([OTHER_SIGNER, SIGNER]);
  });
});
