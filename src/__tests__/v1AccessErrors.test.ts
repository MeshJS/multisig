import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { BotAccessError } from "@/lib/auth/botAccess";
import type { PrismaClient } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import {
  isWalletAccessDenial,
  proxyLookupErrorResponse,
  walletAccessErrorResponse,
} from "@/lib/server/v1AccessErrors";
import { authorizeWalletSignerForV1Tx } from "@/lib/server/v1WalletAuth";
import { authorizeProxyReadForV1, loadActiveProxyForWallet } from "@/lib/server/proxyAccess";
import { assertBotWalletAccess } from "@/lib/auth/botAccess";
import { assertWalletAccess } from "@/server/api/auth";
import { makeBotJwtPayload } from "./apiTestUtils";

// The real access helpers run against this in-memory stand-in, so the
// contract tests below see the errors they actually throw.
const dbMock = {
  wallet: { findUnique: jest.fn<(args: unknown) => Promise<unknown>>() },
  botUser: { findUnique: jest.fn<(args: unknown) => Promise<unknown>>() },
  walletBotAccess: { findUnique: jest.fn<(args: unknown) => Promise<unknown>>() },
  proxy: { findFirst: jest.fn<(args: unknown) => Promise<unknown>>() },
};
// A getter: jest hoists this factory above the `dbMock` declaration.
jest.mock("@/server/db", () => ({
  __esModule: true,
  get db() {
    return dbMock;
  },
}));
const db = dbMock as unknown as PrismaClient;

/** What a Prisma outage looks like to the handler: no `code` we set, internals in the message. */
const prismaOutage = Object.assign(
  new Error("Can't reach database server at `db.internal.example:5432`"),
  { name: "PrismaClientInitializationError" },
);

function coded(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

let consoleError: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  jest.clearAllMocks();
  consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  consoleError.mockRestore();
});

describe("walletAccessErrorResponse", () => {
  it("answers 404 for a wallet the helper could not find", () => {
    expect(walletAccessErrorResponse(coded("Wallet not found", "NOT_FOUND"), "t")).toEqual({
      status: 404,
      body: { error: "Wallet not found" },
    });
  });

  it.each([
    ["ADDRESS_MISMATCH", "Address mismatch"],
    ["NOT_SIGNER", "Not authorized for this wallet"],
    ["BOT_NOT_FOUND", "Bot not found"],
    ["INSUFFICIENT_SCOPE", "Insufficient scope: multisig:sign required"],
    ["FORBIDDEN", "Not authorized for this wallet"],
  ])("answers 403 with the helper's own message for %s", (code, message) => {
    expect(walletAccessErrorResponse(coded(message, code), "t")).toEqual({
      status: 403,
      body: { error: message },
    });
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("keeps a BotAccessError's status, so a bot's unknown wallet is 404 rather than 403", () => {
    expect(walletAccessErrorResponse(new BotAccessError(404, "Wallet not found"), "t")).toEqual({
      status: 404,
      body: { error: "Wallet not found" },
    });
    expect(
      walletAccessErrorResponse(new BotAccessError(403, "Bot not allowed for this wallet"), "t"),
    ).toEqual({ status: 403, body: { error: "Bot not allowed for this wallet" } });
  });

  it("answers an outage with a generic 500 and logs the real error", () => {
    const failure = walletAccessErrorResponse(prismaOutage, "v1/proxyVote");

    expect(failure).toEqual({ status: 500, body: { error: "Internal server error" } });
    expect(JSON.stringify(failure)).not.toContain("db.internal");
    expect(consoleError).toHaveBeenCalledWith(
      "[v1/proxyVote] wallet authorization failed unexpectedly:",
      prismaOutage,
    );
  });

  it("treats an unknown code, a non-string code or a non-Error throw as unexpected", () => {
    for (const thrown of [coded("x", "P1001"), { code: 403 }, "boom", null, undefined]) {
      expect(walletAccessErrorResponse(thrown, "t").status).toBe(500);
    }
  });
});

describe("isWalletAccessDenial", () => {
  // Exactly the errors walletAccessErrorResponse answers with a 4xx, so a
  // handler can map denials and leave everything else on its own 500 path.
  it("is true for the denials the helpers throw on purpose", () => {
    for (const thrown of [
      new BotAccessError(404, "Wallet not found"),
      new TRPCError({ code: "NOT_FOUND", message: "Wallet not found" }),
      new TRPCError({ code: "FORBIDDEN", message: "Not a signer of this wallet" }),
      coded("Address mismatch", "ADDRESS_MISMATCH"),
    ]) {
      expect(isWalletAccessDenial(thrown)).toBe(true);
      expect(walletAccessErrorResponse(thrown, "t").status).toBeLessThan(500);
    }
  });

  it("is false for an outage, an unmapped tRPC code or a non-Error throw", () => {
    for (const thrown of [
      prismaOutage,
      coded("x", "P1001"),
      new TRPCError({ code: "INTERNAL_SERVER_ERROR" }),
      new TRPCError({ code: "UNAUTHORIZED" }),
      { code: 403 },
      "boom",
      null,
      undefined,
    ]) {
      expect(isWalletAccessDenial(thrown)).toBe(false);
    }
  });
});

describe("proxyLookupErrorResponse", () => {
  it("answers 404 with the helper's message when no active proxy matches", () => {
    expect(
      proxyLookupErrorResponse(coded("Active proxy not found for this wallet", "NOT_FOUND"), "t"),
    ).toEqual({ status: 404, body: { error: "Active proxy not found for this wallet" } });
  });

  it("answers an outage with a generic 500 instead of claiming the proxy does not exist", () => {
    const failure = proxyLookupErrorResponse(prismaOutage, "v1/proxySpend");

    expect(failure).toEqual({ status: 500, body: { error: "Internal server error" } });
    expect(consoleError).toHaveBeenCalledWith(
      "[v1/proxySpend] proxy lookup failed unexpectedly:",
      prismaOutage,
    );
  });
});

/**
 * Every denial the real helpers throw must map to a 4xx with a client-facing
 * message. If a helper gains a new denial code without it being added to the
 * mapper, it would silently become a 500 — these cases catch that.
 */
describe("contract with the real access helpers", () => {
  const human = { address: "addr_test1signer" };
  const bot = makeBotJwtPayload();
  const wallet = { id: "w1", signersAddresses: [human.address, bot.address], ownerAddress: "x" };

  async function mapped(run: () => Promise<unknown>) {
    const thrown = await run().then(
      () => {
        throw new Error("expected the helper to deny");
      },
      (error: unknown) => error,
    );
    return walletAccessErrorResponse(thrown, "contract");
  }

  it.each([
    [
      "address mismatch",
      () => authorizeWalletSignerForV1Tx(human as never, "w1", "addr_test1other"),
      { status: 403, body: { error: "Address mismatch" } },
    ],
    [
      "human who is not a signer",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue({ ...wallet, signersAddresses: [] });
        return authorizeWalletSignerForV1Tx(human as never, "w1", human.address);
      },
      { status: 403, body: { error: "Not authorized for this wallet" } },
    ],
    [
      "unknown bot",
      async () => {
        dbMock.botUser.findUnique.mockResolvedValue(null);
        return authorizeWalletSignerForV1Tx(bot, "w1", bot.address);
      },
      { status: 403, body: { error: "Bot not found" } },
    ],
    [
      "bot without multisig:sign",
      async () => {
        dbMock.botUser.findUnique.mockResolvedValue({ botKey: { scope: "[]" } });
        return authorizeWalletSignerForV1Tx(bot, "w1", bot.address);
      },
      { status: 403, body: { error: "Insufficient scope: multisig:sign required" } },
    ],
    [
      "bot on a wallet that does not exist",
      async () => {
        dbMock.botUser.findUnique.mockResolvedValue({ botKey: { scope: '["multisig:sign"]' } });
        dbMock.wallet.findUnique.mockResolvedValue(null);
        return authorizeWalletSignerForV1Tx(bot, "w1", bot.address);
      },
      { status: 404, body: { error: "Wallet not found" } },
    ],
    [
      "bot without a grant",
      async () => {
        dbMock.botUser.findUnique.mockResolvedValue({ botKey: { scope: '["multisig:sign"]' } });
        dbMock.wallet.findUnique.mockResolvedValue(wallet);
        dbMock.walletBotAccess.findUnique.mockResolvedValue(null);
        return authorizeWalletSignerForV1Tx(bot, "w1", bot.address);
      },
      { status: 403, body: { error: "Bot not allowed for this wallet" } },
    ],
    [
      "proxy read: wallet that does not exist",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue(null);
        return authorizeProxyReadForV1({ db, payload: human as never, walletId: "w1", address: human.address });
      },
      { status: 404, body: { error: "Wallet not found" } },
    ],
    [
      "proxy read: human who is not a signer",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue({ ...wallet, signersAddresses: [] });
        return authorizeProxyReadForV1({ db, payload: human as never, walletId: "w1", address: human.address });
      },
      { status: 403, body: { error: "Not authorized for this wallet" } },
    ],
    [
      "proxy read: bot without a grant",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue(wallet);
        dbMock.walletBotAccess.findUnique.mockResolvedValue(null);
        return authorizeProxyReadForV1({ db, payload: bot, walletId: "w1", address: bot.address });
      },
      { status: 403, body: { error: "Not authorized for this wallet" } },
    ],
    // Used directly by addTransaction, submitDatum and the ballot routes.
    [
      "bot on a wallet that does not exist (assertBotWalletAccess)",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue(null);
        return assertBotWalletAccess(db, "w1", bot, true);
      },
      { status: 404, body: { error: "Wallet not found" } },
    ],
    [
      "bot without a grant (assertBotWalletAccess)",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue(wallet);
        dbMock.walletBotAccess.findUnique.mockResolvedValue(null);
        return assertBotWalletAccess(db, "w1", bot, false);
      },
      { status: 403, body: { error: "Bot not allowed for this wallet" } },
    ],
    [
      "observer bot on a mutating route (assertBotWalletAccess)",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue(wallet);
        dbMock.walletBotAccess.findUnique.mockResolvedValue({ role: "observer" });
        return assertBotWalletAccess(db, "w1", bot, true);
      },
      { status: 403, body: { error: "Bot observer cannot perform this action" } },
    ],
    [
      "ballot routes: wallet that does not exist (assertWalletAccess)",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue(null);
        return assertWalletAccess({ db, sessionWallets: [human.address] } as never, "w1");
      },
      { status: 404, body: { error: "Wallet not found" } },
    ],
    [
      "ballot routes: human who is neither signer nor owner (assertWalletAccess)",
      async () => {
        dbMock.wallet.findUnique.mockResolvedValue({ ...wallet, signersAddresses: [] });
        return assertWalletAccess({ db, sessionWallets: [human.address] } as never, "w1");
      },
      { status: 403, body: { error: "Not authorized for this wallet" } },
    ],
  ])("maps the %s denial to a client error", async (_name, run, expected) => {
    expect(await mapped(run)).toEqual(expected);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("maps the real missing-proxy error to 404", async () => {
    dbMock.proxy.findFirst.mockResolvedValue(null);
    const thrown = await loadActiveProxyForWallet({ db, walletId: "w1", proxyId: "p1" }).catch(
      (error: unknown) => error,
    );
    expect(proxyLookupErrorResponse(thrown, "contract")).toEqual({
      status: 404,
      body: { error: "Active proxy not found for this wallet" },
    });
  });

  it("maps a database failure inside the real helper to 500", async () => {
    dbMock.wallet.findUnique.mockRejectedValue(prismaOutage);
    expect(await mapped(() => authorizeWalletSignerForV1Tx(human as never, "w1", human.address))).toEqual({
      status: 500,
      body: { error: "Internal server error" },
    });
  });

  it("maps a database failure inside the ballot routes' checks to 500", async () => {
    dbMock.wallet.findUnique.mockRejectedValue(prismaOutage);
    expect(
      await mapped(() => assertWalletAccess({ db, sessionWallets: [human.address] } as never, "w1")),
    ).toEqual({ status: 500, body: { error: "Internal server error" } });
    expect(await mapped(() => assertBotWalletAccess(db, "w1", bot, false))).toEqual({
      status: 500,
      body: { error: "Internal server error" },
    });
  });
});
