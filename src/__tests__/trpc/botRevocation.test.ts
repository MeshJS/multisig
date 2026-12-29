import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "crypto";

import { cleanupFixtures, seedWallet } from "./fixtures";
import { makeWalletCtx } from "./helpers";

/**
 * Revoking a bot against a real Postgres.
 *
 * A bot JWT is self-contained and lives for an hour, so revocation only takes
 * effect if every bot route re-reads the bot from the database. These specs
 * pin both halves: revokeBotKey removes the bot's wallet grants (which have no
 * foreign key to BotUser and used to outlive it), and the bot access helpers
 * refuse a bot that no longer exists — including grants left behind by
 * revocations made before this fix, and ownerAddress "all" wallets that need
 * no grant at all.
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
let access: typeof import("@/lib/auth/botAccess");
let authorizeProxyReadForV1: typeof import("@/lib/server/proxyAccess").authorizeProxyReadForV1;

const run = randomUUID().replace(/-/g, "").slice(0, 10);
const OWNER = `addr_test1qowner${run}`;

const walletIds: string[] = [];
const botKeyIds: string[] = [];
const botIds: string[] = [];

async function seedBot(label: string): Promise<{ botKeyId: string; botId: string; address: string }> {
  const address = `addr_test1qbot${label}${run}`;
  const botKey = await db.botKey.create({
    data: { ownerAddress: OWNER, name: `bot-${label}`, keyHash: "unused", scope: '["multisig:read","multisig:sign"]' },
  });
  const botUser = await db.botUser.create({
    data: { botKeyId: botKey.id, paymentAddress: address },
  });
  botKeyIds.push(botKey.id);
  botIds.push(botUser.id);
  return { botKeyId: botKey.id, botId: botUser.id, address };
}

async function seedBotWallet(botAddress: string, ownerAddress = OWNER): Promise<string> {
  const { walletId } = await seedWallet(db, OWNER, [botAddress]);
  if (ownerAddress !== OWNER) {
    await db.wallet.update({ where: { id: walletId }, data: { ownerAddress } });
  }
  walletIds.push(walletId);
  return walletId;
}

const botPayload = (botId: string, address: string) => ({ address, botId, type: "bot" as const });

describeWithDb("bot revocation (Postgres)", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
    access = await import("@/lib/auth/botAccess");
    ({ authorizeProxyReadForV1 } = await import("@/lib/server/proxyAccess"));
  });

  afterEach(async () => {
    await db.walletBotAccess.deleteMany({ where: { botId: { in: botIds } } });
    await db.botKey.deleteMany({ where: { id: { in: botKeyIds } } });
    while (walletIds.length) {
      await cleanupFixtures(db, { walletId: walletIds.pop()! });
    }
    botKeyIds.length = 0;
    botIds.length = 0;
  });

  const asOwner = () => createCaller(makeWalletCtx(OWNER, db) as any);

  it("a live bot with a cosigner grant keeps its access", async () => {
    const bot = await seedBot("live");
    const walletId = await seedBotWallet(bot.address);
    await db.walletBotAccess.create({ data: { walletId, botId: bot.botId, role: "cosigner" } });

    await expect(access.getBotWalletAccess(db, walletId, bot.botId)).resolves.toEqual({
      allowed: true,
      role: "cosigner",
    });
    // arrayContaining: any ownerAddress "all" wallet in the database is
    // visible to every live bot too.
    await expect(access.getWalletAccessForBot(db, bot.botId)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ walletId, role: "cosigner" })]),
    );
  });

  it("revokeBotKey removes the bot's grants with the key, and leaves other bots' grants alone", async () => {
    const revoked = await seedBot("revoked");
    const kept = await seedBot("kept");
    const walletId = await seedBotWallet(revoked.address);
    await db.walletBotAccess.createMany({
      data: [
        { walletId, botId: revoked.botId, role: "cosigner" },
        { walletId, botId: kept.botId, role: "observer" },
      ],
    });

    await expect(
      asOwner().bot.revokeBotKey({ botKeyId: revoked.botKeyId, requesterAddress: OWNER }),
    ).resolves.toEqual({ ok: true });

    await expect(db.botKey.findUnique({ where: { id: revoked.botKeyId } })).resolves.toBeNull();
    await expect(db.botUser.findUnique({ where: { id: revoked.botId } })).resolves.toBeNull();
    await expect(
      db.walletBotAccess.findMany({ where: { walletId }, select: { botId: true } }),
    ).resolves.toEqual([{ botId: kept.botId }]);
  });

  it("revokeBotKey still works for a key that was never claimed (no BotUser)", async () => {
    const key = await db.botKey.create({
      data: { ownerAddress: OWNER, name: "unclaimed", keyHash: "unused", scope: "[]" },
    });
    botKeyIds.push(key.id);

    await expect(
      asOwner().bot.revokeBotKey({ botKeyId: key.id, requesterAddress: OWNER }),
    ).resolves.toEqual({ ok: true });
    await expect(db.botKey.findUnique({ where: { id: key.id } })).resolves.toBeNull();
  });

  it("a revoked bot gets no wallet access, even through a grant left behind", async () => {
    // A revocation made before revokeBotKey cleaned up grants: the key and the
    // BotUser are gone, the WalletBotAccess row is not.
    const bot = await seedBot("orphan");
    const walletId = await seedBotWallet(bot.address);
    await db.walletBotAccess.create({ data: { walletId, botId: bot.botId, role: "cosigner" } });
    await db.botKey.delete({ where: { id: bot.botKeyId } });

    await expect(access.getBotWalletAccess(db, walletId, bot.botId)).resolves.toEqual({
      allowed: false,
      reason: "bot_revoked",
    });
    await expect(access.getWalletAccessForBot(db, bot.botId)).resolves.toEqual([]);
    await expect(access.getWalletIdsForBot(db, bot.botId)).resolves.toEqual([]);
    await expect(
      access.assertBotWalletAccess(db, walletId, botPayload(bot.botId, bot.address), false),
    ).rejects.toMatchObject({ name: "BotAccessError", status: 403 });
  });

  it("a revoked bot loses the ownerAddress \"all\" wallets that need no grant", async () => {
    const bot = await seedBot("team");
    const walletId = await seedBotWallet(bot.address, "all");

    await expect(access.getBotWalletAccess(db, walletId, bot.botId)).resolves.toEqual({
      allowed: true,
      role: "cosigner",
    });

    await asOwner().bot.revokeBotKey({ botKeyId: bot.botKeyId, requesterAddress: OWNER });

    await expect(access.getBotWalletAccess(db, walletId, bot.botId)).resolves.toEqual({
      allowed: false,
      reason: "bot_revoked",
    });
    await expect(access.getWalletAccessForBot(db, bot.botId)).resolves.toEqual([]);
  });

  it("a revoked bot cannot tell an existing wallet from a missing one", async () => {
    const bot = await seedBot("probe");
    const existing = await seedBotWallet(bot.address);
    await db.botKey.delete({ where: { id: bot.botKeyId } });
    const payload = botPayload(bot.botId, bot.address);

    for (const walletId of [existing, `missing-${run}`]) {
      await expect(access.getBotWalletAccess(db, walletId, bot.botId)).resolves.toEqual({
        allowed: false,
        reason: "bot_revoked",
      });
      await expect(
        access.assertBotWalletAccess(db, walletId, payload, false),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        authorizeProxyReadForV1({ db, payload, walletId, address: bot.address }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("two concurrent revokes of one key never answer 500", async () => {
    const bot = await seedBot("twice");
    const revoke = () =>
      asOwner()
        .bot.revokeBotKey({ botKeyId: bot.botKeyId, requesterAddress: OWNER })
        .then(
          () => "ok",
          (error: { code?: string }) => error.code,
        );

    // Whichever loses the race either passed the pre-check too (and its
    // delete finds nothing — still ok) or sees the key gone (NOT_FOUND).
    const outcomes = await Promise.all([revoke(), revoke()]);
    expect(outcomes).toContain("ok");
    for (const outcome of outcomes) expect(["ok", "NOT_FOUND"]).toContain(outcome);
    await expect(db.botKey.findUnique({ where: { id: bot.botKeyId } })).resolves.toBeNull();
  });
});
