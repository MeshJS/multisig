import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { TRPCError } from "@trpc/server";
import { createMockResponse, makeBearerAuth } from "./apiTestUtils";

/**
 * GET /api/v1/pendingTransactions and GET /api/v1/freeUtxos with a human
 * signer token. Their tRPC procedures deny a caller who may not read the
 * wallet by throwing TRPCError FORBIDDEN / NOT_FOUND. The handlers used to let
 * that reach their catch-all, so a plain "you are not a signer" came back as
 * 500 Internal Server Error — which bots and MCP clients read as transient
 * and retry — while the bot path of the same routes answered 403/404.
 */

const HUMAN_ADDRESS = "addr_test1qphumansignerfixture0000000000000000000000000";
const WALLET_ID = "wallet-1";

const getWalletMock = jest.fn<(args: unknown) => Promise<unknown>>();
const getPendingTransactionsMock = jest.fn<(args: unknown) => Promise<unknown>>();
const getProviderMock = jest.fn();
const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: jest.fn(),
  cors: jest.fn(async () => undefined),
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: () => true,
  applyBotRateLimit: () => true,
}));

jest.mock("@/lib/security/rateLimit", () => ({
  __esModule: true,
  getClientIP: () => "127.0.0.1",
}));

jest.mock("@/lib/verifyJwt", () => ({
  __esModule: true,
  verifyJwt: () => ({ address: HUMAN_ADDRESS }),
  isBotJwt: () => false,
}));

jest.mock("@/server/db", () => ({ __esModule: true, db: {} }));

jest.mock("@/server/api/root", () => ({
  __esModule: true,
  createCaller: () => ({
    wallet: { getWallet: getWalletMock },
    transaction: { getPendingTransactions: getPendingTransactionsMock },
  }),
}));

jest.mock("@/utils/get-provider", () => ({
  __esModule: true,
  getProvider: getProviderMock,
}));

const forbidden = (message: string) => new TRPCError({ code: "FORBIDDEN", message });
const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "Wallet not found" });
/**
 * A Prisma outage as a procedure surfaces it: tRPC wraps the driver error in
 * INTERNAL_SERVER_ERROR, which is not a denial.
 */
const outage = () =>
  new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    cause: new Error("Can't reach database server at `db.internal.example:5432`"),
  });

type Handler = (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>;
let pendingTransactions: Handler;
let freeUtxos: Handler;

beforeAll(async () => {
  ({ default: pendingTransactions } = await import("../pages/api/v1/pendingTransactions"));
  ({ default: freeUtxos } = await import("../pages/api/v1/freeUtxos"));
});

beforeEach(() => {
  getWalletMock.mockReset();
  getPendingTransactionsMock.mockReset();
  getProviderMock.mockReset();
  consoleErrorSpy.mockClear();
});

function get(): NextApiRequest {
  return {
    method: "GET",
    headers: makeBearerAuth("token"),
    query: { walletId: WALLET_ID, address: HUMAN_ADDRESS },
  } as unknown as NextApiRequest;
}

describe("GET /api/v1/pendingTransactions (human signer token)", () => {
  it("answers 403 with the denial when the caller is not a signer", async () => {
    getWalletMock.mockRejectedValue(forbidden("Not a signer of this wallet"));
    const res = createMockResponse();

    await pendingTransactions(get(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Not a signer of this wallet" });
    expect(getPendingTransactionsMock).not.toHaveBeenCalled();
  });

  it("answers 403, not 404, for an unknown wallet — getWallet filters on signers", async () => {
    // getWallet looks the wallet up by id AND signer, so an unknown id and a
    // wallet the caller does not sign are the same FORBIDDEN denial.
    getWalletMock.mockRejectedValue(forbidden("Not a signer of this wallet"));
    const res = createMockResponse();

    await pendingTransactions(
      { ...get(), query: { walletId: "no-such-wallet", address: HUMAN_ADDRESS } } as unknown as NextApiRequest,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Not a signer of this wallet" });
  });

  it("still answers a database failure with the generic 500 and logs it", async () => {
    getWalletMock.mockRejectedValue(outage());
    const res = createMockResponse();

    await pendingTransactions(get(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal Server Error" });
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});

describe("GET /api/v1/freeUtxos (human signer token)", () => {
  it("answers 403 when the caller is neither signer nor owner", async () => {
    getPendingTransactionsMock.mockRejectedValue(forbidden("Not authorized for this wallet"));
    const res = createMockResponse();

    await freeUtxos(get(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Not authorized for this wallet" });
    expect(getProviderMock).not.toHaveBeenCalled();
  });

  it("answers 404 for a wallet that does not exist", async () => {
    getPendingTransactionsMock.mockRejectedValue(notFound());
    const res = createMockResponse();

    await freeUtxos(get(), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "Wallet not found" });
  });

  it("answers 403 when the owner passes the pending check but is not a signer", async () => {
    // assertWalletAccess admits the owner; getWallet requires a signer.
    getPendingTransactionsMock.mockResolvedValue([]);
    getWalletMock.mockRejectedValue(forbidden("Not a signer of this wallet"));
    const res = createMockResponse();

    await freeUtxos(get(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Not a signer of this wallet" });
    expect(getProviderMock).not.toHaveBeenCalled();
  });

  it("still answers a database failure with the generic 500, without the driver text", async () => {
    getPendingTransactionsMock.mockRejectedValue(outage());
    const res = createMockResponse();

    await freeUtxos(get(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal Server Error" });
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
