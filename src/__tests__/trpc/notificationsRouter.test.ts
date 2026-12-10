import { describe, expect, it, jest, beforeAll, beforeEach } from "@jest/globals";

import { makeWalletCtx } from "./helpers";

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

const SIGNER = "addr_signer";
const COSIGNER = "addr_cosigner";
const WALLET_ID = "wallet-1";

const makeMockDb = () => ({
  wallet: { findUnique: jest.fn() },
  walletSignerNotificationSetting: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    upsert: jest.fn(),
  },
  emailVerificationToken: {
    create: jest.fn(async (_args: unknown): Promise<unknown> => ({ id: "token-new" })),
    updateMany: jest.fn(),
    deleteMany: jest.fn(async (_args: unknown): Promise<unknown> => ({ count: 1 })),
    // No earlier sends unless a test says otherwise.
    findFirst: jest.fn(async (_args: unknown): Promise<unknown> => null),
    count: jest.fn(async (_args: unknown): Promise<number> => 0),
  },
  notificationDelivery: { upsert: jest.fn() },
  transaction: { findUnique: jest.fn() },
  signable: { findUnique: jest.fn() },
});

type MockDb = ReturnType<typeof makeMockDb>;

const wallet = (overrides: Record<string, unknown> = {}) => ({
  id: WALLET_ID,
  name: "Test Wallet",
  signersAddresses: [SIGNER, COSIGNER],
  ownerAddress: null,
  numRequiredSigners: 2,
  type: "atLeast",
  ...overrides,
});

const storedSetting = (overrides: Record<string, unknown> = {}) => ({
  id: "setting-1",
  walletId: WALLET_ID,
  signerAddress: SIGNER,
  email: "signer@example.com",
  emailNormalized: "signer@example.com",
  emailVerifiedAt: new Date(),
  emailOptIn: true,
  notifyTransactionSignatures: true,
  notifySignableSignatures: true,
  notifyThresholdReached: true,
  notifyBallotDeadlines: true,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

function callerFor(mockDb: MockDb, address = SIGNER) {
  return createCaller(makeWalletCtx(address, mockDb) as any);
}

describe("notification router", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("getWalletSignerSetting", () => {
    it("returns opted-in defaults when no row exists", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        null as never,
      );

      const result = await callerFor(mockDb).notification.getWalletSignerSetting({
        walletId: WALLET_ID,
        signerAddress: SIGNER,
      });

      expect(result).toEqual({
        id: null,
        walletId: WALLET_ID,
        signerAddress: SIGNER,
        email: null,
        emailNormalized: null,
        emailVerifiedAt: null,
        emailOptIn: true,
        notifyTransactionSignatures: true,
        notifySignableSignatures: true,
        notifyThresholdReached: true,
        notifyBallotDeadlines: true,
        createdAt: null,
        updatedAt: null,
      });
    });

    it("returns the stored row when present", async () => {
      const mockDb = makeMockDb();
      const setting = storedSetting();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        setting as never,
      );

      await expect(
        callerFor(mockDb).notification.getWalletSignerSetting({
          walletId: WALLET_ID,
          signerAddress: SIGNER,
        }),
      ).resolves.toBe(setting);
    });

    it("rejects a signer address the session has not authorized", async () => {
      const mockDb = makeMockDb();

      await expect(
        callerFor(mockDb, SIGNER).notification.getWalletSignerSetting({
          walletId: WALLET_ID,
          signerAddress: COSIGNER,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mockDb.walletSignerNotificationSetting.findUnique).not.toHaveBeenCalled();
    });

    it("rejects a wallet owner who is not a signer", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(
        wallet({ signersAddresses: [COSIGNER], ownerAddress: SIGNER }) as never,
      );

      await expect(
        callerFor(mockDb, SIGNER).notification.getWalletSignerSetting({
          walletId: WALLET_ID,
          signerAddress: SIGNER,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("upsertWalletSignerSetting", () => {
    it("creates a setting with a normalized email and unverified state", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        null as never,
      );
      mockDb.walletSignerNotificationSetting.upsert.mockResolvedValueOnce(
        storedSetting() as never,
      );
      mockDb.emailVerificationToken.updateMany.mockResolvedValueOnce(
        { count: 0 } as never,
      );

      await callerFor(mockDb).notification.upsertWalletSignerSetting({
        walletId: WALLET_ID,
        signerAddress: SIGNER,
        email: "Signer@Example.com",
      });

      expect(mockDb.walletSignerNotificationSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            email: "Signer@Example.com",
            emailNormalized: "signer@example.com",
            emailVerifiedAt: null,
            emailOptIn: true,
            notifyTransactionSignatures: true,
            notifySignableSignatures: true,
            notifyThresholdReached: true,
            notifyBallotDeadlines: true,
          }),
        }),
      );
    });

    it("persists the threshold and ballot-deadline toggles", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        storedSetting() as never,
      );
      mockDb.walletSignerNotificationSetting.upsert.mockResolvedValueOnce(
        storedSetting({
          notifyThresholdReached: false,
          notifyBallotDeadlines: false,
        }) as never,
      );

      await callerFor(mockDb).notification.upsertWalletSignerSetting({
        walletId: WALLET_ID,
        signerAddress: SIGNER,
        notifyThresholdReached: false,
        notifyBallotDeadlines: false,
      });

      const upsertArgs = mockDb.walletSignerNotificationSetting.upsert.mock
        .calls[0]![0] as { update: Record<string, unknown> };
      expect(upsertArgs.update).toEqual({
        notifyThresholdReached: false,
        notifyBallotDeadlines: false,
      });
      expect(mockDb.emailVerificationToken.updateMany).not.toHaveBeenCalled();
    });

    it("invalidates outstanding verification tokens when the email changes", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        storedSetting({ emailNormalized: "old@example.com" }) as never,
      );
      mockDb.walletSignerNotificationSetting.upsert.mockResolvedValueOnce(
        storedSetting() as never,
      );
      mockDb.emailVerificationToken.updateMany.mockResolvedValueOnce(
        { count: 1 } as never,
      );

      await callerFor(mockDb).notification.upsertWalletSignerSetting({
        walletId: WALLET_ID,
        signerAddress: SIGNER,
        email: "new@example.com",
      });

      // The changed email resets verification and consumes pending tokens.
      expect(mockDb.walletSignerNotificationSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            emailNormalized: "new@example.com",
            emailVerifiedAt: null,
          }),
        }),
      );
      expect(mockDb.emailVerificationToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            walletId: WALLET_ID,
            signerAddress: SIGNER,
            consumedAt: null,
          }),
        }),
      );
    });

    it("updates preferences without touching the stored email", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        storedSetting() as never,
      );
      mockDb.walletSignerNotificationSetting.upsert.mockResolvedValueOnce(
        storedSetting({ notifyTransactionSignatures: false }) as never,
      );

      await callerFor(mockDb).notification.upsertWalletSignerSetting({
        walletId: WALLET_ID,
        signerAddress: SIGNER,
        notifyTransactionSignatures: false,
      });

      const upsertArgs = mockDb.walletSignerNotificationSetting.upsert.mock
        .calls[0]![0] as { update: Record<string, unknown> };
      expect(upsertArgs.update).toEqual({ notifyTransactionSignatures: false });
      expect(mockDb.emailVerificationToken.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("sendVerificationEmail", () => {
    it("requires a saved email address first", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        storedSetting({ email: null, emailNormalized: null }) as never,
      );

      await expect(
        callerFor(mockDb).notification.sendVerificationEmail({
          walletId: WALLET_ID,
          signerAddress: SIGNER,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mockDb.emailVerificationToken.create).not.toHaveBeenCalled();
    });

    it("stores a hashed token and enqueues the verify email", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
        storedSetting() as never,
      );
      mockDb.emailVerificationToken.create.mockResolvedValueOnce({ id: "token-1" } as never);
      mockDb.notificationDelivery.upsert.mockResolvedValueOnce(
        { id: "delivery-1" } as never,
      );

      const result = await callerFor(mockDb).notification.sendVerificationEmail({
        walletId: WALLET_ID,
        signerAddress: SIGNER,
      });

      // NOTIFICATIONS_EMAIL_ENABLED is unset in tests → enqueue only, no send.
      expect(result).toEqual({ deliveryId: "delivery-1", emailEnabled: false });

      const tokenArgs = mockDb.emailVerificationToken.create.mock.calls[0]![0] as {
        data: { tokenHash: string; emailNormalized: string; expiresAt: Date };
      };
      // Only the sha256 hash is persisted, never the raw token.
      expect(tokenArgs.data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(tokenArgs.data.emailNormalized).toBe("signer@example.com");
      expect(tokenArgs.data.expiresAt).toBeInstanceOf(Date);

      expect(mockDb.notificationDelivery.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            eventType: "email.verify",
            recipientAddress: SIGNER,
            recipientEmail: "signer@example.com",
            resourceType: "wallet",
            resourceId: WALLET_ID,
          }),
        }),
      );
    });

    describe("send limits", () => {
      const sendFor = (mockDb: MockDb) =>
        callerFor(mockDb).notification.sendVerificationEmail({
          walletId: WALLET_ID,
          signerAddress: SIGNER,
        });

      const withUnverifiedEmail = (mockDb: MockDb) => {
        mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
        mockDb.walletSignerNotificationSetting.findUnique.mockResolvedValueOnce(
          storedSetting({
            email: "Stranger+1@Example.com",
            emailNormalized: "stranger+1@example.com",
            emailVerifiedAt: null,
          }) as never,
        );
        mockDb.notificationDelivery.upsert.mockResolvedValue(
          { id: "delivery-1" } as never,
        );
      };

      const countWheres = (mockDb: MockDb) =>
        mockDb.emailVerificationToken.count.mock.calls.map(
          (call) => (call[0] as { where: Record<string, unknown> }).where,
        );

      const expectRefusedAndWithdrawn = (mockDb: MockDb) => {
        // The claim row was written (so parallel requests see it) and then
        // withdrawn; nothing was queued for delivery.
        expect(mockDb.emailVerificationToken.deleteMany).toHaveBeenCalledWith({
          where: { id: "token-new" },
        });
        expect(mockDb.notificationDelivery.upsert).not.toHaveBeenCalled();
      };

      it("refuses a resend within the cooldown and mails nothing", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);
        mockDb.emailVerificationToken.findFirst.mockResolvedValueOnce({
          createdAt: new Date(Date.now() - 10_000),
        } as never);

        await expect(sendFor(mockDb)).rejects.toMatchObject({
          code: "TOO_MANY_REQUESTS",
          message: expect.stringMatching(/send another in \d+ seconds?\./),
        });
        expectRefusedAndWithdrawn(mockDb);
      });

      it("refuses once the recipient mailbox has had its quota from any wallet", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);
        // This signer has never sent one, but other wallets already mailed
        // the same stranger: the per-recipient cap is what stops a caller
        // who spins up fresh wallets to get past the per-signer one.
        mockDb.emailVerificationToken.count.mockImplementation((async (args: {
          where: Record<string, unknown>;
        }) => ("OR" in args.where ? 5 : 0)) as never);

        await expect(sendFor(mockDb)).rejects.toMatchObject({
          code: "TOO_MANY_REQUESTS",
          message: expect.stringContaining("sent to this address"),
        });
        expectRefusedAndWithdrawn(mockDb);
      });

      it("refuses once this signer has used its own quota", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);
        mockDb.emailVerificationToken.count.mockImplementation((async (args: {
          where: Record<string, unknown>;
        }) => ("walletId" in args.where ? 5 : 0)) as never);

        await expect(sendFor(mockDb)).rejects.toMatchObject({
          code: "TOO_MANY_REQUESTS",
          message: expect.stringContaining("for this wallet"),
        });
        expectRefusedAndWithdrawn(mockDb);
      });

      it("counts only OTHER rows, after writing its own claim", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);

        await sendFor(mockDb);

        const createOrder =
          mockDb.emailVerificationToken.create.mock.invocationCallOrder[0]!;
        for (const order of [
          ...mockDb.emailVerificationToken.count.mock.invocationCallOrder,
          ...mockDb.emailVerificationToken.findFirst.mock.invocationCallOrder,
        ]) {
          expect(order).toBeGreaterThan(createOrder);
        }
        for (const where of countWheres(mockDb)) {
          expect(where.id).toEqual({ not: "token-new" });
        }
        expect(mockDb.emailVerificationToken.findFirst).toHaveBeenCalledWith({
          where: { id: { not: "token-new" }, walletId: WALLET_ID, signerAddress: SIGNER },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });
        expect(mockDb.emailVerificationToken.deleteMany).not.toHaveBeenCalled();
      });

      it("scopes the per-signer count to this wallet and signer over the last 24h", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);

        await sendFor(mockDb);

        const signerWhere = countWheres(mockDb).find((w) => "walletId" in w) as {
          walletId: string;
          signerAddress: string;
          createdAt: { gte: Date };
        };
        expect(signerWhere.walletId).toBe(WALLET_ID);
        expect(signerWhere.signerAddress).toBe(SIGNER);
        const windowMs = Date.now() - signerWhere.createdAt.gte.getTime();
        expect(Math.abs(windowMs - 24 * 60 * 60 * 1000)).toBeLessThan(1000);
      });

      it("counts per-recipient sends across wallets and +tag variants over the last 24h", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);

        await sendFor(mockDb);

        const where = countWheres(mockDb).find((w) => "OR" in w) as {
          OR: unknown[];
          createdAt: { gte: Date };
        };
        // Not scoped to this wallet — that would let a new wallet start over.
        expect(where).not.toHaveProperty("walletId");
        expect(where.OR).toEqual([
          { emailNormalized: "stranger@example.com" },
          {
            AND: [
              { emailNormalized: { startsWith: "stranger+" } },
              { emailNormalized: { endsWith: "@example.com" } },
            ],
          },
        ]);
        const windowMs = Date.now() - where.createdAt.gte.getTime();
        expect(Math.abs(windowMs - 24 * 60 * 60 * 1000)).toBeLessThan(1000);
      });

      it("sends again once the cooldown has passed and the quotas have room", async () => {
        const mockDb = makeMockDb();
        withUnverifiedEmail(mockDb);
        mockDb.emailVerificationToken.findFirst.mockResolvedValueOnce({
          createdAt: new Date(Date.now() - 61_000),
        } as never);
        mockDb.emailVerificationToken.count.mockResolvedValue(4 as never);

        await expect(sendFor(mockDb)).resolves.toMatchObject({
          deliveryId: "delivery-1",
        });
        expect(mockDb.emailVerificationToken.deleteMany).not.toHaveBeenCalled();
        expect(mockDb.notificationDelivery.upsert).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("sendSignatureReminder", () => {
    const pendingTx = (overrides: Record<string, unknown> = {}) => ({
      id: "tx-1",
      walletId: WALLET_ID,
      state: 0,
      signedAddresses: [],
      rejectedAddresses: [],
      description: null,
      txJson: JSON.stringify({ body: {} }),
      ...overrides,
    });

    it("rejects a recipient who is not a wallet signer", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);

      await expect(
        callerFor(mockDb).notification.sendSignatureReminder({
          walletId: WALLET_ID,
          resourceType: "transaction",
          resourceId: "tx-1",
          recipientAddress: "addr_outsider",
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("throws NOT_FOUND when the transaction belongs to another wallet", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.transaction.findUnique.mockResolvedValueOnce(
        pendingTx({ walletId: "other-wallet" }) as never,
      );

      await expect(
        callerFor(mockDb).notification.sendSignatureReminder({
          walletId: WALLET_ID,
          resourceType: "transaction",
          resourceId: "tx-1",
          recipientAddress: COSIGNER,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("rejects reminders for recipients who already signed", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.transaction.findUnique.mockResolvedValueOnce(
        pendingTx({ signedAddresses: [COSIGNER] }) as never,
      );

      await expect(
        callerFor(mockDb).notification.sendSignatureReminder({
          walletId: WALLET_ID,
          resourceType: "transaction",
          resourceId: "tx-1",
          recipientAddress: COSIGNER,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("enqueues a reminder delivery targeted at the one recipient", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.transaction.findUnique.mockResolvedValueOnce(pendingTx() as never);
      mockDb.walletSignerNotificationSetting.findMany.mockResolvedValueOnce([
        storedSetting({
          signerAddress: COSIGNER,
          email: "cosigner@example.com",
          emailNormalized: "cosigner@example.com",
        }),
      ] as never);
      mockDb.notificationDelivery.upsert.mockResolvedValueOnce(
        { id: "delivery-1" } as never,
      );

      const result = await callerFor(mockDb).notification.sendSignatureReminder({
        walletId: WALLET_ID,
        resourceType: "transaction",
        resourceId: "tx-1",
        recipientAddress: COSIGNER,
      });

      expect(result).toEqual([{ id: "delivery-1" }]);
      expect(
        mockDb.walletSignerNotificationSetting.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            walletId: WALLET_ID,
            signerAddress: { in: [COSIGNER] },
          }),
        }),
      );
      expect(mockDb.notificationDelivery.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            eventType: "signature.reminder",
            recipientAddress: COSIGNER,
            recipientEmail: "cosigner@example.com",
            resourceType: "transaction",
            resourceId: "tx-1",
            status: "pending",
          }),
        }),
      );
    });

    it("throws NOT_FOUND for a missing signable", async () => {
      const mockDb = makeMockDb();
      mockDb.wallet.findUnique.mockResolvedValueOnce(wallet() as never);
      mockDb.signable.findUnique.mockResolvedValueOnce(null as never);

      await expect(
        callerFor(mockDb).notification.sendSignatureReminder({
          walletId: WALLET_ID,
          resourceType: "signable",
          resourceId: "sig-1",
          recipientAddress: COSIGNER,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });
});
