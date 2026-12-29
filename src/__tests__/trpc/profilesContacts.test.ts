import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { randomBytes } from "node:crypto";
import { base32nopad, bech32 } from "@scure/base";

import { makeAnonymousCtx, makeSessionCtx, makeWalletCtx } from "./helpers";
import { cleanupFixtures, seedUser, seedWallet } from "./fixtures";
import { createMockResponse, makeApiRequest } from "../apiTestUtils";

jest.mock("superjson", () => ({
  __esModule: true,
  default: { serialize: (v: unknown) => v, deserialize: (v: unknown) => v },
}));
jest.mock("@/server/auth", () => ({ getServerAuthSession: jest.fn() }));
jest.mock("@/lib/observability/audit", () => ({ audit: jest.fn() }));
jest.mock("@/lib/cors", () => ({
  cors: jest.fn(async () => undefined),
  addCorsCacheBustingHeaders: jest.fn(),
}));

let createCaller: typeof import("@/server/api/root").createCaller;
let db: typeof import("@/server/db").db;

function address(header = 0x60, prefix = "addr_test") {
  return bech32.encode(
    prefix,
    bech32.toWords(Uint8Array.from([header, ...randomBytes(28)])),
    false,
  );
}

const alice = address();
const bob = address();
const owner = address();
const outsider = address();
const script = address(0x70);
const active = { activeAddress: alice };
const avatarCid =
  "b" +
  base32nopad
    .encode(Uint8Array.from([1, 0x55, 0x12, 32, ...randomBytes(32)]))
    .toLowerCase();
const walletIds: string[] = [];

function as(account: string, others: string[] = []) {
  return createCaller({
    ...makeWalletCtx(account),
    sessionWallets: [account, ...others],
    db,
  });
}

describe("profile and contact access (Postgres)", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
    await seedUser(db, alice);
    await seedUser(db, bob);
  });

  afterAll(async () => {
    if (!db) return;
    await db.contact.deleteMany({ where: { walletId: { in: walletIds } } });
    for (const walletId of walletIds) await cleanupFixtures(db, { walletId });
    await db.user.deleteMany({ where: { address: { in: [alice, bob] } } });
    await db.$disconnect();
  });

  it("requires a proven address even when another address has a session", async () => {
    const anonymous = createCaller({ ...makeAnonymousCtx(), db });
    await expect(anonymous.profile.getMine(active)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(anonymous.personalContact.list(active)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      as(bob).profile.saveMine({ ...active, displayName: "Other" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(bob).personalContact.list(active)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      as(outsider).profile.getMine({ activeAddress: outsider }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("defaults to private, limits fields and supports clearing in a multi-address session", async () => {
    const mine = { activeAddress: bob };
    const nextAuth = createCaller({ ...makeSessionCtx(bob), db });
    const empty = {
      displayName: null,
      bio: null,
      avatarCid: null,
      visibility: "PRIVATE",
    };
    await expect(nextAuth.profile.getMine(mine)).resolves.toEqual(empty);
    expect(
      await db.userProfile.count({ where: { user: { address: bob } } }),
    ).toBe(0);
    const account = as(alice, [bob]);
    await expect(
      account.profile.saveMine({
        ...mine,
        displayName: "  Bob ",
        bio: " Hi ",
        avatarCid,
      }),
    ).resolves.toEqual({ ...empty, displayName: "Bob", bio: "Hi", avatarCid });
    await expect(
      account.profile.saveMine({ ...mine, bio: "x".repeat(161) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      account.profile.saveMine({
        ...mine,
        avatarCid: "https://example.org/a.png",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      account.profile.saveMine({
        ...mine,
        displayName: "",
        bio: null,
        avatarCid: null,
      }),
    ).resolves.toEqual(empty);
  });

  it("only discloses opted-in current signers who accepted this particular wallet", async () => {
    const { walletId } = await seedWallet(db, bob, [alice]);
    walletIds.push(walletId);
    await db.wallet.update({
      where: { id: walletId },
      data: { ownerAddress: owner },
    });
    const view = (viewer: string) =>
      as(viewer).profile.forWallet({ walletId, activeAddress: viewer });
    const accept = (value: boolean) =>
      as(alice).wallet.updateWalletVerifiedList({
        walletId,
        verified: value ? [alice] : [],
      });
    const profile = { displayName: "Alice", avatarCid, bio: "Signer" };
    await as(alice).profile.saveMine({
      ...active,
      ...profile,
      visibility: "ACCEPTED_WALLETS",
    });
    await as(bob).wallet.updateWalletVerifiedList({
      walletId,
      verified: [alice, bob],
    });
    await expect(view(bob)).resolves.toEqual({});
    await expect(
      as(bob).wallet.updateWalletVerifiedList({
        ...active,
        walletId,
        verified: [alice],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await accept(true);
    await expect(view(bob)).resolves.toEqual({ [alice]: profile });
    await expect(view(owner)).resolves.toEqual({ [alice]: profile });
    await expect(view(outsider)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(outsider, [bob]).profile.forWallet({
        walletId,
        activeAddress: outsider,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const publicUser = await as(bob).user.getUserByAddress({ address: alice });
    expect(publicUser).not.toHaveProperty("profile");
    const other = await seedWallet(db, bob, [alice]);
    walletIds.push(other.walletId);
    await expect(
      as(bob).profile.forWallet({ ...other, activeAddress: bob }),
    ).resolves.toEqual({});
    await Promise.all([
      as(bob, [alice]).wallet.updateWalletVerifiedList({
        ...active,
        walletId,
        verified: [],
      }),
      as(bob).wallet.updateWalletVerifiedList({
        walletId,
        verified: [alice, bob],
      }),
    ]);
    await expect(view(bob)).resolves.toEqual({});
    await accept(true);
    await as(alice).profile.saveMine({ ...active, visibility: "PRIVATE" });
    await expect(view(bob)).resolves.toEqual({});
    await as(alice).profile.saveMine({
      ...active,
      visibility: "ACCEPTED_WALLETS",
    });
    await db.wallet.update({
      where: { id: walletId },
      data: { signersAddresses: [bob] },
    });
    await expect(view(bob)).resolves.toEqual({});
  });

  it("keeps acceptance and personal data out of wallet creation, imports and exports", async () => {
    const signer = address();
    const mine = { activeAddress: signer };
    const { userId } = await seedUser(db, signer);
    try {
      const caller = as(signer);
      await caller.profile.saveMine({
        ...mine,
        displayName: "Private name",
        visibility: "ACCEPTED_WALLETS",
      });
      await caller.personalContact.create({
        ...mine,
        name: "Private contact",
        address: script,
        description: "Private notes",
      });
      const template = {
        name: "Treasury",
        description: "",
        signersAddresses: [bob, signer],
        signersDescriptions: ["", ""],
        signersStakeKeys: ["", ""],
        signersDRepKeys: ["", ""],
        scriptCbor: "deadbeef",
        numRequiredSigners: 1,
        verified: [signer],
      };
      const created = await caller.wallet.createWallet({
        ...template,
        type: "atLeast",
        ownerAddress: signer,
      });
      walletIds.push(created.id);
      const imported = await as(bob).wallet.importWallet({
        ...template,
        source: "cbor",
        scriptType: "atLeast",
        verifiedSigner: bob,
      });
      walletIds.push(imported.id);
      for (const wallet of [created, imported]) {
        expect(wallet.verified).toEqual([]);
        await expect(
          as(bob).profile.forWallet({
            activeAddress: bob,
            walletId: wallet.id,
          }),
        ).resolves.toEqual({});
      }
      const shared = {
        name: "Shared vendor",
        address: script,
        description: "Shared memo",
      };
      await caller.contact.create({ ...mine, walletId: created.id, ...shared });
      const withoutContacts = await caller.wallet.exportTransferPayload({
        walletId: created.id,
        includeContacts: false,
      });
      expect(withoutContacts.contacts).toBeUndefined();
      const payload = await caller.wallet.exportTransferPayload({
        walletId: created.id,
        includeContacts: true,
      });
      expect(payload.contacts).toEqual([shared]);
      expect(JSON.stringify(payload)).not.toMatch(
        /Private (name|contact|notes)/,
      );
      // Exercise the receiving API against the same isolated Postgres. A
      // recipient can be in both books under entirely different names.
      const { default: receive } =
        await import("@/pages/api/v1/wallet/transfer/import");
      const response = createMockResponse();
      await receive(
        makeApiRequest({
          method: "POST",
          headers: { host: "multisig.test", "x-forwarded-for": "192.0.2.1" },
          body: payload,
        }),
        response,
      );
      expect(response.statusCode).toBe(200);
      const { newWalletId } = jest.mocked(response.json).mock.calls[0]![0] as {
        newWalletId: string;
      };
      try {
        const rows = await db.contact.findMany({
          where: { walletId: newWalletId },
          select: { name: true, address: true, description: true },
        });
        expect(rows).toEqual([shared]);
        await expect(caller.personalContact.list(mine)).resolves.toMatchObject([
          {
            name: "Private contact",
            description: "Private notes",
            address: script,
          },
        ]);
        await expect(caller.profile.getMine(mine)).resolves.toMatchObject({
          displayName: "Private name",
        });
      } finally {
        await db.contact.deleteMany({ where: { walletId: newWalletId } });
        await db.newWallet.delete({ where: { id: newWalletId } });
      }
      await expect(
        as(bob).wallet.exportTransferPayload({
          walletId: created.id,
          includeContacts: true,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await db.user.delete({ where: { id: userId } });
    }
  });

  it("isolates personal records even by ID and handles concurrent duplicate writes", async () => {
    const book = as(alice).personalContact;
    const input = {
      ...active,
      name: "  Contractor  ",
      address: script,
      description: " private ",
    };
    const saved = await book.create(input);
    expect(saved).toEqual({
      id: expect.any(String),
      name: "Contractor",
      address: script,
      description: "private",
    });
    const other = as(bob).personalContact;
    const mine = { activeAddress: bob };
    await expect(other.list(mine)).resolves.toEqual([]);
    await expect(
      other.update({ ...mine, id: saved.id, name: "Other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.delete({ ...mine, id: saved.id })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    const create = () =>
      other.create({ ...mine, address: script, name: "Supplier" });
    const attempts = await Promise.allSettled([create(), create()]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts).toContainEqual(
      expect.objectContaining({
        status: "rejected",
        reason: expect.objectContaining({ code: "CONFLICT" }),
      }),
    );
    await expect(
      as(bob, [alice]).personalContact.list(active),
    ).resolves.toEqual([saved]);
    await expect(
      book.update({ ...active, id: saved.id, description: "" }),
    ).resolves.toMatchObject({ description: null });
    await book.delete({ ...active, id: saved.id });
    await expect(book.list(active)).resolves.toEqual([]);
    await expect(other.list(mine)).resolves.toMatchObject([
      { name: "Supplier" },
    ]);
  });

  it("rejects blank and oversized labels, reward addresses, wrong networks and malformed recipients", async () => {
    const hexAccount = "61" + randomBytes(28).toString("hex");
    const { walletId } = await seedWallet(db, hexAccount);
    walletIds.push(walletId);
    const recipient = address(0x61, "addr");
    await expect(
      as(hexAccount).contact.create({
        walletId,
        name: "Mainnet",
        address: recipient,
      }),
    ).resolves.toMatchObject({ address: recipient });
    const book = as(alice).personalContact;
    for (const change of [
      { name: " " },
      { name: "x".repeat(129) },
      { description: "x".repeat(1001) },
      { address: address(0xe0, "stake_test") },
      { address: address(0x61, "addr") },
      { address: address(0x61) },
      { address: "addr_test1typo" },
    ]) {
      await expect(
        book.create({ ...active, address: script, name: "Name", ...change }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("keeps simultaneous shared writes unique per wallet and scopes ID edits to the active account", async () => {
    const one = await seedWallet(db, alice, [bob]);
    walletIds.push(one.walletId);
    const two = await seedWallet(db, alice);
    walletIds.push(two.walletId);
    const create = (account: string) =>
      as(account).contact.create({
        ...one,
        activeAddress: account,
        name: account,
        address: script,
      });
    const writes = await Promise.allSettled([create(alice), create(bob)]);
    expect(writes.filter((w) => w.status === "fulfilled")).toHaveLength(1);
    expect(writes).toContainEqual(
      expect.objectContaining({
        status: "rejected",
        reason: expect.objectContaining({ code: "CONFLICT" }),
      }),
    );
    const entry = await as(alice).contact.create({
      ...two,
      ...active,
      name: "Second book",
      address: script,
    });
    const session = as(bob, [alice]).contact;
    const attempt = { activeAddress: bob, id: entry.id };
    await expect(
      session.update({ ...attempt, name: "New" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(session.delete(attempt)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(session.getAll({ ...two, ...active })).resolves.toMatchObject([
      { name: "Second book" },
    ]);
    expect(await session.getAll({ ...one, activeAddress: bob })).toHaveLength(
      1,
    );
  });

  it("preserves shared access and lets an owner correct a legacy address", async () => {
    const { walletId } = await seedWallet(db, alice, [bob]);
    walletIds.push(walletId);
    await db.wallet.update({
      where: { id: walletId },
      data: { ownerAddress: owner },
    });
    const books = (address: string) =>
      as(address, [alice]).contact.listWallets({ activeAddress: address });
    const entry = { id: walletId, name: expect.any(String) };
    expect(await books(owner)).toContainEqual(entry);
    expect(await books(bob)).toContainEqual(entry);
    expect(await books(outsider)).not.toContainEqual(entry);
    await expect(
      as(outsider).contact.listWallets(active),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const row = await db.contact.create({
      data: { walletId, address: "legacy", name: "Old" },
    });
    await expect(
      as(owner).contact.update({ id: row.id, name: "  New " }),
    ).resolves.toMatchObject({ name: "New" });
    await expect(
      as(alice).contact.update({ id: row.id, address: "bad" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await as(owner).contact.update({ id: row.id, address: script });
    await expect(
      as(bob).contact.create({ walletId, name: "Conflict", address: script }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      as(outsider, [alice]).contact.getAll({
        walletId,
        activeAddress: outsider,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(alice).contact.getAll({ walletId, ...active }),
    ).resolves.toMatchObject([{ name: "New", address: script }]);
    await expect(
      as(outsider).contact.delete({ id: row.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
