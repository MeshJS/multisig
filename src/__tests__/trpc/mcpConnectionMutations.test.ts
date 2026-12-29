import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "crypto";

import { makeWalletCtx } from "./helpers";

/**
 * mcp.updateConnectionScopes and mcp.revokeConnection against a real Postgres.
 *
 * `db` is wrapped in a retry proxy that turns every model call into a plain
 * Promise, and Prisma's array form of $transaction rejects anything that is not
 * one of its own lazy PrismaPromises. Both mutations used the array form, so
 * each answered with an error — after Promise.resolve() had already run the
 * individual writes outside any transaction. The mocked-db unit specs in
 * mcpConnections.test.ts cannot see this; only the real client can.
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

const run = randomUUID().replace(/-/g, "").slice(0, 10);
const SUBJECT = `addr_test1qsubject${run}`;
const CLIENT_ID = `client-${run}`;

describeWithDb("mcp connection mutations (Postgres)", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
  });

  afterEach(async () => {
    await db.oAuthRefreshToken.deleteMany({ where: { clientId: CLIENT_ID } });
    await db.oAuthGrant.deleteMany({ where: { clientId: CLIENT_ID } });
  });

  async function seedConnection() {
    await db.oAuthGrant.create({
      data: {
        subjectAddress: SUBJECT,
        clientId: CLIENT_ID,
        scopes: ["wallets:read", "ballots:write"],
        grantedAddresses: [SUBJECT],
      },
    });
    await db.oAuthRefreshToken.create({
      data: {
        tokenHash: `hash-${randomUUID()}`,
        clientId: CLIENT_ID,
        subjectAddress: SUBJECT,
        grantedAddresses: [SUBJECT],
        scopes: ["wallets:read", "ballots:write"],
        resource: "https://example.test/api/mcp",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
  }

  const asSubject = () => createCaller(makeWalletCtx(SUBJECT, db) as any);

  it("revokeConnection drops the grant, revokes the refresh tokens and answers ok", async () => {
    await seedConnection();

    await expect(
      asSubject().mcp.revokeConnection({ clientId: CLIENT_ID, requesterAddress: SUBJECT }),
    ).resolves.toEqual({ ok: true, refreshTokensRevoked: 1 });

    await expect(db.oAuthGrant.count({ where: { clientId: CLIENT_ID } })).resolves.toBe(0);
    await expect(
      db.oAuthRefreshToken.count({ where: { clientId: CLIENT_ID, revokedAt: null } }),
    ).resolves.toBe(0);
  });

  it("updateConnectionScopes narrows the grant and its refresh tokens together and answers ok", async () => {
    await seedConnection();

    await expect(
      asSubject().mcp.updateConnectionScopes({
        clientId: CLIENT_ID,
        requesterAddress: SUBJECT,
        scopes: ["wallets:read"],
      }),
    ).resolves.toEqual({ ok: true, scopes: ["wallets:read"] });

    await expect(
      db.oAuthGrant.findFirst({ where: { clientId: CLIENT_ID }, select: { scopes: true } }),
    ).resolves.toEqual({ scopes: ["wallets:read"] });
    await expect(
      db.oAuthRefreshToken.findFirst({ where: { clientId: CLIENT_ID }, select: { scopes: true } }),
    ).resolves.toEqual({ scopes: ["wallets:read"] });
  });
});
