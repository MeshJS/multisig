import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

/**
 * Unit tests for performClaim: address-less registrations (no BotUser until
 * the bot's first botAuth, botId null), and how each rejection leaves the
 * transaction — a wrong code is returned so its spent attempt commits, every
 * other rejection throws so the transaction rolls back. The behaviour against
 * a real Postgres (lockout, racing claims) is in trpc/botClaim.test.ts.
 */

let performClaim: typeof import("../lib/auth/claimBot").performClaim;
let sha256: (input: string) => string;

const findPendingBotMock: jest.Mock = jest.fn();
const createBotKeyMock: jest.Mock = jest.fn();
const createBotUserMock: jest.Mock = jest.fn();
const updatePendingBotMock: jest.Mock = jest.fn();
const updateClaimTokenMock: jest.Mock = jest.fn();
const reserveAttemptMock: jest.Mock = jest.fn();
const findClaimTokenMock: jest.Mock = jest.fn();

const tx = {
  pendingBot: { findUnique: findPendingBotMock, update: updatePendingBotMock },
  botKey: { create: createBotKeyMock },
  botUser: { create: createBotUserMock },
  botClaimToken: {
    update: updateClaimTokenMock,
    updateMany: reserveAttemptMock,
    findUnique: findClaimTokenMock,
  },
} as any;

const CLAIM_CODE = "claim-code-0123456789abcdef";

function pendingBotFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "pending-1",
    name: "Test Bot",
    paymentAddress: null,
    stakeAddress: null,
    requestedScopes: JSON.stringify(["multisig:read"]),
    status: "UNCLAIMED",
    expiresAt: new Date(Date.now() + 60_000),
    claimToken: {
      id: "token-1",
      tokenHash: sha256(CLAIM_CODE),
      attempts: 0,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
    },
    ...overrides,
  };
}

beforeAll(async () => {
  process.env.JWT_SECRET ??= "test-secret-for-claim-bot";
  ({ performClaim } = await import("../lib/auth/claimBot"));
  ({ sha256 } = await import("../lib/auth/botKey"));
});

beforeEach(() => {
  jest.clearAllMocks();
  createBotKeyMock.mockImplementation(async (args: any) => ({ id: "botkey-1", ...args.data }));
  createBotUserMock.mockImplementation(async (args: any) => ({ id: "botuser-1", ...args.data }));
  (updatePendingBotMock as any).mockResolvedValue({});
  (updateClaimTokenMock as any).mockResolvedValue({});
  (reserveAttemptMock as any).mockResolvedValue({ count: 1 });
});

const claim = (claimCode = CLAIM_CODE) =>
  performClaim(tx, {
    pendingBotId: "pending-1",
    claimCode,
    approvedScopes: null,
    ownerAddress: "addr_test1owner",
  });

describe("performClaim", () => {
  it("claims an address-less registration without creating a BotUser", async () => {
    (findPendingBotMock as any).mockResolvedValue(pendingBotFixture());

    const outcome = await claim();
    if (!outcome.ok) throw outcome.error;
    const result = outcome.result;

    expect(createBotUserMock).not.toHaveBeenCalled();
    expect(result.botId).toBeNull();
    expect(result.botKeyId).toBe("botkey-1");
    // The claim itself still completes: bot marked CLAIMED with a secret.
    expect(updatePendingBotMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CLAIMED" }),
      }),
    );
  });

  it("still creates the BotUser when the registration carried an address", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      pendingBotFixture({ paymentAddress: "addr_test1qpbotclaimfixture0000000000000000000" }),
    );

    const outcome = await claim();
    if (!outcome.ok) throw outcome.error;
    const result = outcome.result;

    expect(createBotUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentAddress: "addr_test1qpbotclaimfixture0000000000000000000",
          displayName: "Test Bot",
        }),
      }),
    );
    expect(result.botId).toBe("botuser-1");
  });

  it("spends an attempt before comparing the code, and returns a wrong code instead of throwing it", async () => {
    (findPendingBotMock as any).mockResolvedValue(pendingBotFixture());

    const outcome = await claim("not-the-claim-code-0123456789");

    expect(reserveAttemptMock).toHaveBeenCalledWith({
      where: { id: "token-1", consumedAt: null, attempts: { lt: 3 } },
      data: { attempts: { increment: 1 } },
    });
    expect(outcome).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "invalid_or_expired_claim_code", status: 409 }),
    });
    expect(createBotKeyMock).not.toHaveBeenCalled();
    expect(updatePendingBotMock).not.toHaveBeenCalled();
  });

  it("reports a token consumed by a concurrent claim as already claimed", async () => {
    (findPendingBotMock as any).mockResolvedValue(pendingBotFixture());
    (reserveAttemptMock as any).mockResolvedValue({ count: 0 });
    (findClaimTokenMock as any).mockResolvedValue({ consumedAt: new Date() });

    await expect(claim()).rejects.toMatchObject({ code: "bot_already_claimed", status: 409 });
    expect(createBotKeyMock).not.toHaveBeenCalled();
  });

  it("reports a registration deleted while the claim waited as not found", async () => {
    (findPendingBotMock as any).mockResolvedValue(pendingBotFixture());
    (reserveAttemptMock as any).mockResolvedValue({ count: 0 });
    (findClaimTokenMock as any).mockResolvedValue(null);

    await expect(claim()).rejects.toMatchObject({ code: "bot_not_found", status: 404 });
  });

  // Also pins the order: the attempt is spent before a right code can mint anything.
  it("reports attempts used up by concurrent guesses as locked out, even for the right code", async () => {
    (findPendingBotMock as any).mockResolvedValue(pendingBotFixture());
    (reserveAttemptMock as any).mockResolvedValue({ count: 0 });
    (findClaimTokenMock as any).mockResolvedValue({ consumedAt: null });

    await expect(claim()).rejects.toMatchObject({ code: "claim_locked_out", status: 409 });
    expect(createBotKeyMock).not.toHaveBeenCalled();
  });

  it("turns an address already bound to another bot into a 409 that rolls the claim back", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      pendingBotFixture({ paymentAddress: "addr_test1qpbotclaimfixture0000000000000000000" }),
    );
    (createBotUserMock as any).mockRejectedValue(Object.assign(new Error("Unique constraint"), { code: "P2002" }));

    await expect(claim()).rejects.toMatchObject({ code: "address_already_registered", status: 409 });
    expect(updatePendingBotMock).not.toHaveBeenCalled();
  });

  it("does not disguise other database errors as a conflict", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      pendingBotFixture({ paymentAddress: "addr_test1qpbotclaimfixture0000000000000000000" }),
    );
    const failure = new Error("connection reset");
    (createBotUserMock as any).mockRejectedValue(failure);

    await expect(claim()).rejects.toBe(failure);
  });
});
