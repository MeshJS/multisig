import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { Prisma } from "@prisma/client";

import { makeSessionCtx, makeWalletCtx } from "./helpers";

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

let createCaller: typeof import("@/server/api/root").createCaller;

// Bech32 payload charset excludes 1, b, i and o, so these stand in for real
// addresses while still passing the router's shape check.
const SIGNER = `addr_test1qs${"q".repeat(50)}`;
const OUTSIDER = `addr_test1qr${"q".repeat(50)}`;
const GUEST = `addr_test1qz${"q".repeat(50)}`;

const makeMockDb = () => ({
  wallet: { findMany: jest.fn() },
  user: { findMany: jest.fn() },
  proxy: { findUnique: jest.fn(), findMany: jest.fn() },
  proxyMember: {
    findMany: jest.fn(),
    createMany: jest.fn(),
    update: jest.fn(),
    deleteMany: jest.fn(),
  },
});

const proxyRow = {
  id: "proxy-1",
  walletId: "wallet-1",
  userId: null,
  proxyAddress: "addr_test1proxy",
  authTokenId: "token-1",
  paramUtxo: "txhash#0",
  description: "Treasury proxy",
  isActive: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const signerWallet = {
  id: "wallet-1",
  signersAddresses: [SIGNER],
};

describe("proxy member management", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("listProxyMembers", () => {
    it("returns members and manage rights for a signer of the controlling wallet", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findMany.mockResolvedValue([proxyRow] as never);
      mockDb.proxyMember.findMany.mockResolvedValue([
        {
          id: "member-1",
          proxyId: "proxy-1",
          address: GUEST,
          role: "viewer",
          label: "Auditor",
          invitedBy: SIGNER,
          createdAt: new Date("2026-02-01T00:00:00Z"),
        },
      ] as never);

      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);
      const result = await caller.proxy.listProxyMembers({ proxyIds: ["proxy-1"] });

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ proxyId: "proxy-1", canManage: true, role: "owner" });
      expect(result[0]!.members).toHaveLength(1);
      expect(result[0]!.members[0]).toMatchObject({ address: GUEST, isSelf: false });
    });

    it("omits proxies the caller has no access to instead of throwing", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findMany.mockResolvedValue([proxyRow] as never);
      // No membership rows for the outsider.
      mockDb.proxyMember.findMany.mockResolvedValue([] as never);

      const caller = createCaller(makeWalletCtx(OUTSIDER, mockDb) as any);

      await expect(
        caller.proxy.listProxyMembers({ proxyIds: ["proxy-1"] }),
      ).resolves.toEqual([]);
    });

    it("grants read access to an invited member who is not a signer", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findMany.mockResolvedValue([proxyRow] as never);
      mockDb.proxyMember.findMany.mockResolvedValue([
        {
          id: "member-1",
          proxyId: "proxy-1",
          address: GUEST,
          role: "viewer",
          label: null,
          invitedBy: SIGNER,
          createdAt: new Date("2026-02-01T00:00:00Z"),
        },
      ] as never);

      const caller = createCaller(makeWalletCtx(GUEST, mockDb) as any);
      const result = await caller.proxy.listProxyMembers({ proxyIds: ["proxy-1"] });

      expect(result[0]).toMatchObject({ canManage: false, role: "viewer" });
      expect(result[0]!.members[0]).toMatchObject({ isSelf: true });
    });
  });

  /**
   * A page of proxy cards asks for all of them at once. Access is resolved for
   * the whole set in a fixed number of reads, whatever the number of proxies
   * or connected wallets — and resolved the same way it is for one proxy.
   */
  describe("listProxyMembers over many proxies", () => {
    // A second and third connected wallet of the same person.
    const SECOND = `addr_test1qp${"q".repeat(50)}`;
    const THIRD = `addr_test1qy${"q".repeat(50)}`;
    const USER_ID = "user-of-third";

    const wallets = [
      { id: "wallet-signed", signersAddresses: [SECOND] },
      { id: "wallet-foreign", signersAddresses: [OUTSIDER] },
    ];
    const users = [
      { id: USER_ID, address: THIRD },
      { id: "user-foreign", address: OUTSIDER },
    ];
    const grants = [
      { proxyId: "p-viewer", address: SIGNER, role: "viewer" },
      { proxyId: "p-manager", address: SECOND, role: "viewer" },
      { proxyId: "p-manager", address: THIRD, role: "manager" },
      // A grant to someone else must not leak to the caller.
      { proxyId: "p-none", address: OUTSIDER, role: "manager" },
    ].map((grant, index) => ({
      id: `member-${index}`,
      label: null,
      invitedBy: OUTSIDER,
      createdAt: new Date(`2026-02-0${index + 1}T00:00:00Z`),
      ...grant,
    }));

    const proxy = (id: string, walletId: string | null, userId: string | null) => ({
      ...proxyRow,
      id,
      walletId,
      userId,
    });
    const proxies = [
      proxy("p-wallet-owner", "wallet-signed", null),
      proxy("p-user-owner", null, USER_ID),
      // Either owner path is enough on its own.
      proxy("p-both", "wallet-foreign", USER_ID),
      proxy("p-viewer", "wallet-foreign", null),
      proxy("p-manager", null, "user-foreign"),
      proxy("p-none", "wallet-foreign", "user-foreign"),
      proxy("p-orphan", "wallet-deleted", null),
    ];

    const inList = (value: string, filter?: { in: string[] }) =>
      !filter || filter.in.includes(value);

    /** Answers the queries the way Postgres would for the rows above. */
    const makeTableDb = () => {
      const db = makeMockDb();
      db.wallet.findMany.mockImplementation((async (args: any) =>
        wallets.filter((w) => inList(w.id, args?.where?.id))) as never);
      db.user.findMany.mockImplementation((async (args: any) =>
        users.filter((u) => inList(u.id, args?.where?.id))) as never);
      db.proxy.findMany.mockImplementation((async (args: any) =>
        proxies.filter((p) => inList(p.id, args?.where?.id))) as never);
      db.proxyMember.findMany.mockImplementation((async (args: any) =>
        grants.filter(
          (g) =>
            inList(g.proxyId, args?.where?.proxyId) &&
            inList(g.address, args?.where?.address),
        )) as never);
      return db;
    };

    const callerWithThreeWallets = (db: ReturnType<typeof makeMockDb>) =>
      createCaller({
        ...makeWalletCtx(SIGNER, db),
        sessionWallets: [SIGNER, SECOND, THIRD],
      } as any);

    it("grants each proxy what its owner path or grant allows", async () => {
      const db = makeTableDb();
      const result = await callerWithThreeWallets(db).proxy.listProxyMembers({
        proxyIds: proxies.map((p) => p.id),
      });

      const access = Object.fromEntries(
        result.map((entry) => [entry.proxyId, { role: entry.role, canManage: entry.canManage }]),
      );
      expect(access).toEqual({
        "p-wallet-owner": { role: "owner", canManage: true },
        "p-user-owner": { role: "owner", canManage: true },
        "p-both": { role: "owner", canManage: true },
        "p-viewer": { role: "viewer", canManage: false },
        // The strongest of the caller's grants wins.
        "p-manager": { role: "manager", canManage: true },
      });
    });

    it("reads wallets, users and grants once each, however many proxies", async () => {
      const db = makeTableDb();
      await callerWithThreeWallets(db).proxy.listProxyMembers({
        proxyIds: proxies.map((p) => p.id),
      });

      expect(db.wallet.findMany).toHaveBeenCalledTimes(1);
      expect(db.user.findMany).toHaveBeenCalledTimes(1);
      // One for the caller's grants, one for the member lists.
      expect(db.proxyMember.findMany).toHaveBeenCalledTimes(2);
      // Only proxies the caller does not own need a grant lookup.
      const grantQuery = db.proxyMember.findMany.mock.calls[0]![0] as any;
      expect([...grantQuery.where.proxyId.in].sort()).toEqual(
        ["p-manager", "p-none", "p-orphan", "p-viewer"],
      );
      expect([...grantQuery.where.address.in].sort()).toEqual(
        [SIGNER, SECOND, THIRD].sort(),
      );
    });

    it("skips the grant lookup when the caller owns every proxy", async () => {
      const db = makeTableDb();
      await callerWithThreeWallets(db).proxy.listProxyMembers({
        proxyIds: ["p-wallet-owner", "p-user-owner"],
      });

      // Only the member-list read is left.
      expect(db.proxyMember.findMany).toHaveBeenCalledTimes(1);
    });

    it("fails the request when a read fails instead of hiding owned proxies", async () => {
      const db = makeTableDb();
      db.wallet.findMany.mockRejectedValueOnce(new Error("connection reset") as never);

      await expect(
        callerWithThreeWallets(db).proxy.listProxyMembers({
          proxyIds: ["p-wallet-owner"],
        }),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    });

    it("resolves a single proxy the same way for getProxyById", async () => {
      const db = makeTableDb();
      db.proxy.findUnique.mockImplementation((async (args: any) =>
        proxies.find((p) => p.id === args.where.id) ?? null) as never);
      const caller = callerWithThreeWallets(db);

      // Owned only through the user row of the third connected wallet.
      await expect(caller.proxy.getProxyById({ id: "p-user-owner" })).resolves.toMatchObject({
        id: "p-user-owner",
      });
      await expect(caller.proxy.getProxyById({ id: "p-none" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
  });

  describe("addProxyMembers", () => {
    it("rejects a caller with no access to the proxy", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findUnique.mockResolvedValue(proxyRow as never);
      mockDb.proxyMember.findMany.mockResolvedValue([] as never);

      const caller = createCaller(makeWalletCtx(OUTSIDER, mockDb) as any);

      await expect(
        caller.proxy.addProxyMembers({
          proxyId: "proxy-1",
          members: [{ address: GUEST, role: "viewer" }],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      expect(mockDb.proxyMember.createMany).not.toHaveBeenCalled();
    });

    it("rejects a viewer trying to invite someone else", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findUnique.mockResolvedValue(proxyRow as never);
      mockDb.proxyMember.findMany.mockResolvedValue([
        { id: "m", proxyId: "proxy-1", address: GUEST, role: "viewer" },
      ] as never);

      const caller = createCaller(makeWalletCtx(GUEST, mockDb) as any);

      await expect(
        caller.proxy.addProxyMembers({
          proxyId: "proxy-1",
          members: [{ address: OUTSIDER, role: "viewer" }],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("allows a member with the manager role to invite", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findUnique.mockResolvedValue(proxyRow as never);
      mockDb.proxyMember.findMany.mockResolvedValue([
        { id: "m", proxyId: "proxy-1", address: GUEST, role: "manager" },
      ] as never);
      mockDb.proxyMember.createMany.mockResolvedValue({ count: 1 } as never);

      const caller = createCaller(makeWalletCtx(GUEST, mockDb) as any);

      await expect(
        caller.proxy.addProxyMembers({
          proxyId: "proxy-1",
          members: [{ address: OUTSIDER, role: "viewer", label: "Ops" }],
        }),
      ).resolves.toEqual({ added: 1, requested: 1 });

      expect(mockDb.proxyMember.createMany).toHaveBeenCalledWith({
        data: [
          {
            proxyId: "proxy-1",
            address: OUTSIDER,
            role: "viewer",
            label: "Ops",
            invitedBy: GUEST,
          },
        ],
        skipDuplicates: true,
      });
    });

    it("rejects malformed addresses before touching the database", async () => {
      const mockDb = makeMockDb();
      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);

      await expect(
        caller.proxy.addProxyMembers({
          proxyId: "proxy-1",
          members: [{ address: "not-an-address", role: "viewer" }],
        }),
      ).rejects.toBeInstanceOf(Error);

      expect(mockDb.proxy.findUnique).not.toHaveBeenCalled();
      expect(mockDb.proxyMember.createMany).not.toHaveBeenCalled();
    });

    it("collapses duplicate addresses in a single request", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findUnique.mockResolvedValue(proxyRow as never);
      mockDb.proxyMember.createMany.mockResolvedValue({ count: 1 } as never);

      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);

      await expect(
        caller.proxy.addProxyMembers({
          proxyId: "proxy-1",
          members: [
            { address: GUEST, role: "viewer" },
            { address: GUEST, role: "manager" },
          ],
        }),
      ).resolves.toEqual({ added: 1, requested: 1 });
    });
  });

  describe("updateProxyMember", () => {
    const prismaError = (code: string) =>
      new Prisma.PrismaClientKnownRequestError("prisma says no", {
        code,
        clientVersion: "test",
      });

    const asSigner = () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findUnique.mockResolvedValue(proxyRow as never);
      return mockDb;
    };

    it("changes a member's role for a signer of the controlling wallet", async () => {
      const mockDb = asSigner();
      const updated = { id: "m", proxyId: "proxy-1", address: GUEST, role: "manager" };
      mockDb.proxyMember.update.mockResolvedValue(updated as never);

      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);

      await expect(
        caller.proxy.updateProxyMember({
          proxyId: "proxy-1",
          address: GUEST,
          role: "manager",
        }),
      ).resolves.toEqual(updated);

      expect(mockDb.proxyMember.update).toHaveBeenCalledWith({
        where: { proxyId_address: { proxyId: "proxy-1", address: GUEST } },
        data: { role: "manager" },
      });
    });

    it("clears the label when given an empty one", async () => {
      const mockDb = asSigner();
      mockDb.proxyMember.update.mockResolvedValue({} as never);

      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);
      await caller.proxy.updateProxyMember({
        proxyId: "proxy-1",
        address: GUEST,
        label: "   ",
      });

      expect(mockDb.proxyMember.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { label: null } }),
      );
    });

    it("rejects a request that changes nothing", async () => {
      const mockDb = asSigner();
      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);

      await expect(
        caller.proxy.updateProxyMember({ proxyId: "proxy-1", address: GUEST }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mockDb.proxyMember.update).not.toHaveBeenCalled();
    });

    it("rejects a viewer changing someone's role", async () => {
      const mockDb = asSigner();
      mockDb.proxyMember.findMany.mockResolvedValue([
        { id: "m", proxyId: "proxy-1", address: GUEST, role: "viewer" },
      ] as never);

      const caller = createCaller(makeWalletCtx(GUEST, mockDb) as any);

      await expect(
        caller.proxy.updateProxyMember({
          proxyId: "proxy-1",
          address: GUEST,
          role: "manager",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mockDb.proxyMember.update).not.toHaveBeenCalled();
    });

    it("answers NOT_FOUND, not a 500, for an address with no grant", async () => {
      // e.g. another manager removed this member while the list was open.
      const mockDb = asSigner();
      mockDb.proxyMember.update.mockRejectedValue(prismaError("P2025") as never);

      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);

      const attempt = caller.proxy.updateProxyMember({
        proxyId: "proxy-1",
        address: OUTSIDER,
        role: "viewer",
      });
      await expect(attempt).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "This address does not have access to the proxy.",
      });
    });

    it("still surfaces other database failures as server errors", async () => {
      const mockDb = asSigner();
      mockDb.proxyMember.update.mockRejectedValue(prismaError("P1001") as never);

      const caller = createCaller(makeWalletCtx(SIGNER, mockDb) as any);

      await expect(
        caller.proxy.updateProxyMember({
          proxyId: "proxy-1",
          address: GUEST,
          role: "viewer",
        }),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    });
  });

  describe("removeProxyMember", () => {
    it("lets a viewer remove their own access without manage rights", async () => {
      const mockDb = makeMockDb();
      mockDb.proxyMember.deleteMany.mockResolvedValue({ count: 1 } as never);

      const caller = createCaller(makeWalletCtx(GUEST, mockDb) as any);

      await expect(
        caller.proxy.removeProxyMember({ proxyId: "proxy-1", address: GUEST }),
      ).resolves.toEqual({ removed: true });

      // Self-removal short-circuits the manage check entirely.
      expect(mockDb.proxy.findUnique).not.toHaveBeenCalled();
      expect(mockDb.proxyMember.deleteMany).toHaveBeenCalledWith({
        where: { proxyId: "proxy-1", address: GUEST },
      });
    });

    it("rejects removing someone else without manage rights", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findMany.mockResolvedValue([signerWallet] as never);
      mockDb.proxy.findUnique.mockResolvedValue(proxyRow as never);
      mockDb.proxyMember.findMany.mockResolvedValue([
        { id: "m", proxyId: "proxy-1", address: GUEST, role: "viewer" },
      ] as never);

      const caller = createCaller(makeWalletCtx(GUEST, mockDb) as any);

      await expect(
        caller.proxy.removeProxyMember({ proxyId: "proxy-1", address: OUTSIDER }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      expect(mockDb.proxyMember.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe("getSharedProxies", () => {
    it("returns active proxies shared with the caller", async () => {
      const mockDb = makeMockDb();
      mockDb.proxyMember.findMany.mockResolvedValue([
        {
          id: "member-1",
          proxyId: "proxy-1",
          address: GUEST,
          role: "manager",
          label: "Auditor",
          invitedBy: SIGNER,
          createdAt: new Date("2026-02-01T00:00:00Z"),
        },
      ] as never);
      mockDb.proxy.findMany.mockResolvedValue([proxyRow] as never);

      const caller = createCaller(makeSessionCtx(GUEST, mockDb) as any);
      const result = await caller.proxy.getSharedProxies();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: "proxy-1",
        role: "manager",
        memberAddress: GUEST,
      });
    });

    it("returns an empty list when nothing is shared", async () => {
      const mockDb = makeMockDb();
      mockDb.proxyMember.findMany.mockResolvedValue([] as never);

      const caller = createCaller(makeSessionCtx(GUEST, mockDb) as any);

      await expect(caller.proxy.getSharedProxies()).resolves.toEqual([]);
      expect(mockDb.proxy.findMany).not.toHaveBeenCalled();
    });
  });
});
