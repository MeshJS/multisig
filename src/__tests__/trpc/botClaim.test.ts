import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "crypto";

import { makeWalletCtx } from "./helpers";

/**
 * Claiming a registered bot against a real Postgres.
 *
 * Both claim paths (POST /api/v1/botClaim and the bot.claimBot tRPC mutation)
 * run the claim inside one database transaction. These specs pin what that
 * transaction has to guarantee:
 *
 * - a wrong claim code counts against the registration's attempt limit. The
 *   counter used to be written and then rolled back together with the
 *   rejected claim, so the lockout never engaged;
 * - a claim code is consumed once, even when two claims race with it;
 * - a registration whose address meanwhile belongs to another bot is a
 *   conflict the human can act on, not an internal error.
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
let claimBot: typeof import("@/lib/auth/claimBot").claimBot;
let generateClaimCode: () => string;
let sha256: (input: string) => string;

const run = randomUUID().replace(/-/g, "").slice(0, 10);
const OWNER = `addr_test1qowner${run}`;

const pendingBotIds: string[] = [];
const botKeyOwners = new Set<string>([OWNER]);

async function seedRegistration(paymentAddress: string | null = null) {
  const claimCode = generateClaimCode();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
  const pendingBot = await db.pendingBot.create({
    data: {
      name: `bot-${run}`,
      paymentAddress,
      requestedScopes: JSON.stringify(["multisig:read"]),
      expiresAt,
      claimToken: { create: { tokenHash: sha256(claimCode), expiresAt } },
    },
  });
  pendingBotIds.push(pendingBot.id);
  return { pendingBotId: pendingBot.id, claimCode };
}

const claimInput = (pendingBotId: string, claimCode: string) => ({
  pendingBotId,
  claimCode,
  approvedScopes: null,
  ownerAddress: OWNER,
});

const wrongCode = (claimCode: string) =>
  (claimCode[0] === "A" ? "B" : "A") + claimCode.slice(1);

describeWithDb("bot claim (Postgres)", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
    ({ claimBot } = await import("@/lib/auth/claimBot"));
    ({ generateClaimCode, sha256 } = await import("@/lib/auth/botKey"));
  });

  afterEach(async () => {
    // BotUser rows cascade from BotKey; claim tokens cascade from PendingBot.
    await db.botKey.deleteMany({ where: { ownerAddress: { in: [...botKeyOwners] } } });
    await db.pendingBot.deleteMany({ where: { id: { in: pendingBotIds } } });
    pendingBotIds.length = 0;
  });

  it("counts every wrong code, so the right code is refused once the attempts are used up", async () => {
    const { pendingBotId, claimCode } = await seedRegistration();

    for (let i = 0; i < 3; i++) {
      await expect(claimBot(db, claimInput(pendingBotId, wrongCode(claimCode)))).rejects.toMatchObject({
        code: "invalid_or_expired_claim_code",
        status: 409,
      });
    }
    const token = await db.botClaimToken.findUnique({ where: { pendingBotId } });
    expect(token?.attempts).toBe(3);
    expect(token?.consumedAt).toBeNull();

    await expect(claimBot(db, claimInput(pendingBotId, claimCode))).rejects.toMatchObject({
      code: "claim_locked_out",
    });
    expect(await db.botKey.count({ where: { ownerAddress: OWNER } })).toBe(0);
    expect((await db.pendingBot.findUnique({ where: { id: pendingBotId } }))?.status).toBe("UNCLAIMED");
  });

  it("still accepts the right code after a typo", async () => {
    const { pendingBotId, claimCode } = await seedRegistration();

    await expect(claimBot(db, claimInput(pendingBotId, wrongCode(claimCode)))).rejects.toMatchObject({
      code: "invalid_or_expired_claim_code",
    });
    const result = await claimBot(db, claimInput(pendingBotId, claimCode));

    expect(result.botKeyId).toEqual(expect.any(String));
    const pending = await db.pendingBot.findUnique({ where: { id: pendingBotId } });
    expect(pending).toMatchObject({ status: "CLAIMED", botKeyId: result.botKeyId });
    expect(pending?.secretCipher).toEqual(expect.any(String));
  });

  it("lets only one of several simultaneous claims with the right code through", async () => {
    const { pendingBotId, claimCode } = await seedRegistration();

    const outcomes = await Promise.allSettled(
      Array.from({ length: 4 }, () => claimBot(db, claimInput(pendingBotId, claimCode))),
    );

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    for (const r of rejected) expect(r.reason).toMatchObject({ code: "bot_already_claimed", status: 409 });

    // No orphaned keys from the losing claims, and the pickup row points at the winner's key.
    const keys = await db.botKey.findMany({ where: { ownerAddress: OWNER } });
    expect(keys).toHaveLength(1);
    const pending = await db.pendingBot.findUnique({ where: { id: pendingBotId } });
    expect(pending?.botKeyId).toBe(keys[0]!.id);
  });

  it("does not let simultaneous wrong guesses exceed the attempt limit", async () => {
    const { pendingBotId, claimCode } = await seedRegistration();

    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, () => claimBot(db, claimInput(pendingBotId, wrongCode(claimCode)))),
    );

    const codes = outcomes.map((o) => (o as PromiseRejectedResult).reason?.code).sort();
    expect(codes.filter((c) => c === "invalid_or_expired_claim_code")).toHaveLength(3);
    expect(codes.filter((c) => c === "claim_locked_out")).toHaveLength(3);
    expect((await db.botClaimToken.findUnique({ where: { pendingBotId } }))?.attempts).toBe(3);
  });

  it("answers CONFLICT, not an internal error, when the address already belongs to another bot", async () => {
    const address = `addr_test1qtaken${run}`;
    const otherOwner = `addr_test1qother${run}`;
    botKeyOwners.add(otherOwner);
    await db.botKey.create({
      data: {
        ownerAddress: otherOwner,
        name: "earlier bot",
        keyHash: "unused",
        scope: '["multisig:read"]',
        botUser: { create: { paymentAddress: address } },
      },
    });
    const { pendingBotId, claimCode } = await seedRegistration(address);

    const caller = createCaller(makeWalletCtx(OWNER, db) as any);
    await expect(
      caller.bot.claimBot({ requesterAddress: OWNER, pendingBotId, claimCode, approvedScopes: ["multisig:read"] }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "address_already_registered" });

    // The whole claim rolled back: no key for the claimer, registration still claimable later.
    expect(await db.botKey.count({ where: { ownerAddress: OWNER } })).toBe(0);
    const token = await db.botClaimToken.findUnique({ where: { pendingBotId } });
    expect(token?.consumedAt).toBeNull();
    expect((await db.pendingBot.findUnique({ where: { id: pendingBotId } }))?.status).toBe("UNCLAIMED");
  });
});
