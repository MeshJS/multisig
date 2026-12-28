import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { TRPCError } from "@trpc/server";

import { createCaller } from "@/server/api/root";

// A Cardano address is public; the Discord account or Nostr key someone linked
// to it is not. These specs pin who may read which.

const ALICE = "addr_test1qalice";
const BOB = "addr_test1qbob";

const aliceRow = {
  id: "user-alice",
  address: ALICE,
  stakeAddress: "stake_test1ualice",
  drepKeyHash: "drep-alice",
  nostrKey: "npub-alice",
  discordId: "111111111111111111",
};

const db = {
  user: {
    upsert: jest.fn<(args: any) => Promise<any>>(),
    findUnique: jest.fn<(args: any) => Promise<any>>(),
    findMany: jest.fn<(args: any) => Promise<any>>(),
  },
  wallet: { findMany: jest.fn<(args: any) => Promise<any>>() },
};

// getDiscordIds fixtures. CAROL co-signs a wallet with ALICE; DAVE's only
// wallet is with ERIN; OWNER owns ALICE+CAROL's wallet without signing it.
const CAROL = "addr_test1qcarol";
const DAVE = "addr_test1qdave";
const ERIN = "addr_test1qerin";
const OWNER = "addr_test1qowner";

const discordByAddress: Record<string, string> = {
  [ALICE]: "111111111111111111",
  [BOB]: "222222222222222222",
  [CAROL]: "333333333333333333",
  [DAVE]: "444444444444444444",
  [ERIN]: "555555555555555555",
  // Linked once, then unlinked: unlinkDiscord blanks the column.
  [OWNER]: "",
};

const wallets = [
  { signersAddresses: [ALICE, CAROL], ownerAddress: OWNER },
  { signersAddresses: [DAVE, ERIN], ownerAddress: DAVE },
];

// Evaluates the one where-shape getDiscordIds sends, so the specs exercise
// the router's membership rule rather than a canned answer. The same query
// runs against Postgres in trpc/getDiscordIds.test.ts.
db.wallet.findMany.mockImplementation(async (args: any) => {
  const [membership, target] = args.where.AND;
  const callers: string[] = membership.OR[0].signersAddresses.hasSome;
  const owners: string[] = membership.OR[1].ownerAddress.in;
  const wanted: string[] = target.signersAddresses.hasSome;
  return wallets
    .filter(
      (w) =>
        (w.signersAddresses.some((a) => callers.includes(a)) ||
          owners.includes(w.ownerAddress)) &&
        w.signersAddresses.some((a) => wanted.includes(a)),
    )
    .map((w) => ({ signersAddresses: w.signersAddresses }));
});

db.user.findMany.mockImplementation(async (args: any) =>
  (args.where.address.in as string[])
    .filter((a) => a in discordByAddress)
    .map((address) => ({ address, discordId: discordByAddress[address]! })),
);

// Mimics Prisma's `select`: returns only the selected columns, so a test can
// tell what the query asked the database for, not just what came back.
db.user.findUnique.mockImplementation(async (args: any) => {
  if (args.where.address !== ALICE) return null;
  if (!args.select) return { ...aliceRow };
  return Object.fromEntries(
    Object.keys(args.select)
      .filter((key) => args.select[key])
      .map((key) => [key, (aliceRow as Record<string, unknown>)[key]]),
  );
});

const anonymous = () =>
  createCaller({
    db: db as any,
    session: null,
    sessionAddress: null,
    sessionWallets: [],
    primaryWallet: null,
    ip: "203.0.113.1",
  });

const walletSession = (primary: string, wallets: string[] = [primary]) =>
  createCaller({
    db: db as any,
    session: null,
    sessionAddress: primary,
    sessionWallets: wallets,
    primaryWallet: primary,
    ip: "203.0.113.2",
  });

const nextAuthSession = (address: string) =>
  createCaller({
    db: db as any,
    session: { user: { id: address }, expires: new Date(Date.now() + 60_000).toISOString() },
    sessionAddress: address,
    sessionWallets: [],
    primaryWallet: null,
    ip: "203.0.113.3",
  });

beforeEach(() => {
  db.user.findUnique.mockClear();
  db.user.findMany.mockClear();
  db.wallet.findMany.mockClear();
});

describe("user reward addresses", () => {
  const hex = "e0" + "ab".repeat(28);
  const reward = "stake_test1uz46h2at4w46h2at4w46h2at4w46h2at4w46h2at4w46h2cwudutw";

  it("normalizes both branches of the onboarding upsert", async () => {
    db.user.upsert.mockResolvedValueOnce({ ...aliceRow, stakeAddress: reward });
    await walletSession(ALICE).user.createUser({ address: ALICE, stakeAddress: hex });
    expect(db.user.upsert).toHaveBeenCalledWith({
      where: { address: ALICE },
      create: expect.objectContaining({ stakeAddress: reward }),
      update: expect.objectContaining({ stakeAddress: reward }),
    });
  });

  it("normalizes previously stored hex for the owner and public lookup", async () => {
    for (const caller of [walletSession(ALICE), anonymous()]) {
      db.user.findUnique.mockResolvedValueOnce({ ...aliceRow, stakeAddress: hex });
      const user = await caller.user.getUserByAddress({ address: ALICE });
      expect(user?.stakeAddress).toBe(reward);
    }
  });
});

describe("user.getUserByAddress", () => {
  it("keeps profile and personal book reads separate even for co-signers and linked accounts", async () => {
    for (const caller of [
      anonymous(),
      walletSession(CAROL),
      walletSession(BOB, [BOB, ALICE]),
      nextAuthSession(ALICE),
    ]) {
      const user = await caller.user.getUserByAddress({ address: ALICE });
      expect(user).not.toHaveProperty("profile");
      expect(user).not.toHaveProperty("personalContacts");
      const query = db.user.findUnique.mock.calls.at(-1)![0];
      expect(query.include).toBeUndefined();
      expect(query.select ?? {}).not.toHaveProperty("profile");
      expect(query.select ?? {}).not.toHaveProperty("personalContacts");
    }
  });

  it("gives an anonymous caller only the on-chain columns", async () => {
    const user = await anonymous().user.getUserByAddress({ address: ALICE });

    expect(user).toEqual({
      id: "user-alice",
      address: ALICE,
      stakeAddress: "stake_test1ualice",
      drepKeyHash: "drep-alice",
      discordId: "",
      nostrKey: null,
    });
  });

  it("asks the database for an allowlist, so a new private column stays private", async () => {
    await anonymous().user.getUserByAddress({ address: ALICE });

    const args = db.user.findUnique.mock.calls[0]![0];
    expect(Object.keys(args.select).sort()).toEqual(
      ["address", "drepKeyHash", "id", "stakeAddress"],
    );
  });

  it("does not show another signed-in user someone else's Discord account", async () => {
    const user = await walletSession(BOB).user.getUserByAddress({ address: ALICE });

    expect(user?.discordId).toBe("");
    expect(user?.nostrKey).toBeNull();
    expect(user?.stakeAddress).toBe("stake_test1ualice");
  });

  it("returns the full row to the address's own wallet session", async () => {
    const user = await walletSession(ALICE).user.getUserByAddress({ address: ALICE });

    expect(user).toEqual(aliceRow);
  });

  it("counts any wallet verified in the session as the caller's own, not only the primary", async () => {
    const user = await walletSession(BOB, [BOB, ALICE]).user.getUserByAddress({
      address: ALICE,
    });

    expect(user?.discordId).toBe(aliceRow.discordId);
  });

  it("returns the full row to a NextAuth session for that address", async () => {
    const user = await nextAuthSession(ALICE).user.getUserByAddress({ address: ALICE });

    expect(user?.discordId).toBe(aliceRow.discordId);
    expect(user?.nostrKey).toBe(aliceRow.nostrKey);
  });

  it("still answers null for an address with no user row", async () => {
    await expect(
      anonymous().user.getUserByAddress({ address: "addr_test1qnobody" }),
    ).resolves.toBeNull();
  });
});

describe("user.getUserDiscordId", () => {
  it("still requires a session", async () => {
    await expect(
      anonymous().user.getUserDiscordId({ address: ALICE }),
    ).rejects.toBeInstanceOf(TRPCError);
  });

  it("returns the caller's own linked Discord account", async () => {
    await expect(
      walletSession(ALICE).user.getUserDiscordId({ address: ALICE }),
    ).resolves.toBe(aliceRow.discordId);
  });

  it("accepts any wallet verified in the session, not only the primary", async () => {
    await expect(
      walletSession(BOB, [BOB, ALICE]).user.getUserDiscordId({ address: ALICE }),
    ).resolves.toBe(aliceRow.discordId);
  });

  it("accepts a NextAuth session for that address", async () => {
    await expect(
      nextAuthSession(ALICE).user.getUserDiscordId({ address: ALICE }),
    ).resolves.toBe(aliceRow.discordId);
  });

  it("answers null for someone else's address, without reading their row", async () => {
    await expect(
      walletSession(BOB).user.getUserDiscordId({ address: ALICE }),
    ).resolves.toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("user.getDiscordIds", () => {
  it("still requires a session", async () => {
    await expect(
      anonymous().user.getDiscordIds({ addresses: [ALICE] }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("returns the Discord accounts of signers who share a wallet with the caller", async () => {
    await expect(
      walletSession(ALICE).user.getDiscordIds({ addresses: [ALICE, CAROL] }),
    ).resolves.toEqual({
      [ALICE]: discordByAddress[ALICE],
      [CAROL]: discordByAddress[CAROL],
    });
  });

  it("leaves out addresses the caller shares no wallet with", async () => {
    await expect(
      walletSession(ALICE).user.getDiscordIds({ addresses: [CAROL, DAVE, BOB] }),
    ).resolves.toEqual({ [CAROL]: discordByAddress[CAROL] });
  });

  it("does not read any user row for a caller who shares no wallet with the addresses", async () => {
    await expect(
      walletSession(BOB).user.getDiscordIds({ addresses: [ALICE, CAROL, DAVE] }),
    ).resolves.toEqual({});
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("counts the wallet owner as sharing the wallet, like assertWalletAccess", async () => {
    await expect(
      walletSession(OWNER).user.getDiscordIds({ addresses: [ALICE, CAROL, DAVE] }),
    ).resolves.toEqual({
      [ALICE]: discordByAddress[ALICE],
      [CAROL]: discordByAddress[CAROL],
    });
  });

  it("uses every wallet verified in the session, not only the primary", async () => {
    // ERIN is reachable only through DAVE's wallet, and DAVE is not primary.
    await expect(
      walletSession(BOB, [BOB, DAVE]).user.getDiscordIds({ addresses: [ERIN, DAVE, ALICE] }),
    ).resolves.toEqual({
      [ERIN]: discordByAddress[ERIN],
      [DAVE]: discordByAddress[DAVE],
    });
  });

  it("leaves out an address whose Discord link was removed", async () => {
    await expect(
      walletSession(OWNER).user.getDiscordIds({ addresses: [OWNER] }),
    ).resolves.toEqual({});
    expect(db.user.findMany).toHaveBeenCalledTimes(1);
  });

  it("answers the caller's own address without a wallet lookup", async () => {
    await expect(
      nextAuthSession(BOB).user.getDiscordIds({ addresses: [BOB] }),
    ).resolves.toEqual({ [BOB]: discordByAddress[BOB] });
    expect(db.wallet.findMany).not.toHaveBeenCalled();
  });
});
