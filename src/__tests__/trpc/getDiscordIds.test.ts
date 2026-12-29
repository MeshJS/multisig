import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "crypto";

import { cleanupFixtures, seedWallet } from "./fixtures";
import { makeWalletCtx } from "./helpers";

/**
 * user.getDiscordIds against a real Postgres. The unit specs in
 * userLookupPrivacy.test.ts pin the membership rule with an in-memory
 * evaluator; this suite pins that the Prisma query (array `hasSome`, the
 * owner branch) really selects the wallets that rule describes.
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

// Membership is a string comparison, so unique fake addresses keep this suite
// from colliding with rows other suites leave behind.
const run = randomUUID().replace(/-/g, "").slice(0, 10);
const SIGNER = `addr_test1qsigner${run}`;
const COSIGNER = `addr_test1qcosigner${run}`;
const STRANGER = `addr_test1qstranger${run}`;
const STRANGERS_COSIGNER = `addr_test1qstrangerco${run}`;
const OWNER = `addr_test1qowner${run}`;

const discordIds: Record<string, string> = {
  [SIGNER]: "100000000000000001",
  [COSIGNER]: "100000000000000002",
  [STRANGER]: "100000000000000003",
  [STRANGERS_COSIGNER]: "100000000000000004",
};

const walletIds: string[] = [];

describeWithDb("user.getDiscordIds (Postgres)", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
  });

  afterEach(async () => {
    while (walletIds.length) {
      await cleanupFixtures(db, { walletId: walletIds.pop()! });
    }
    await db.user.deleteMany({ where: { address: { in: Object.keys(discordIds) } } });
  });

  async function seed() {
    for (const [address, discordId] of Object.entries(discordIds)) {
      await db.user.create({
        data: { address, stakeAddress: `stake_${address}`, discordId },
      });
    }
    const shared = await seedWallet(db, SIGNER, [COSIGNER]);
    const theirs = await seedWallet(db, STRANGER, [STRANGERS_COSIGNER]);
    walletIds.push(shared.walletId, theirs.walletId);
    // seedWallet makes the first signer the owner; hand the shared wallet to
    // an owner who is not a signer to exercise the owner branch.
    await db.wallet.update({ where: { id: shared.walletId }, data: { ownerAddress: OWNER } });
  }

  const as = (address: string) => createCaller(makeWalletCtx(address, db) as any);
  const everyone = Object.keys(discordIds);

  it("answers a signer for its co-signers and itself only", async () => {
    await seed();
    await expect(as(SIGNER).user.getDiscordIds({ addresses: everyone })).resolves.toEqual({
      [SIGNER]: discordIds[SIGNER],
      [COSIGNER]: discordIds[COSIGNER],
    });
  });

  it("answers a non-signing owner for the wallet's signers", async () => {
    await seed();
    await expect(as(OWNER).user.getDiscordIds({ addresses: everyone })).resolves.toEqual({
      [SIGNER]: discordIds[SIGNER],
      [COSIGNER]: discordIds[COSIGNER],
    });
  });

  it("answers an outsider with nothing", async () => {
    await seed();
    await expect(
      as(`addr_test1qnobody${run}`).user.getDiscordIds({ addresses: everyone }),
    ).resolves.toEqual({});
  });
});
