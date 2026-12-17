import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse, makeBearerAuth, makeBotJwtPayload } from "./apiTestUtils";

/**
 * Authorization outcomes of POST /api/v1/ballotRationaleAnchor. The anchoring
 * itself (document shape, hashing) is specified in rationaleAnchor.test.ts;
 * this suite only pins how a denial and an outage reach the caller, and that
 * neither pins anything to IPFS.
 */

const verifyJwtMock: jest.Mock = jest.fn();
const isBotJwtMock: jest.Mock = jest.fn();
const assertBotWalletAccessMock: jest.Mock = jest.fn();
const assertWalletAccessMock: jest.Mock = jest.fn();
const findBotUserMock: jest.Mock = jest.fn();
const findBallotMock: jest.Mock = jest.fn();
const pinJsonLdMock: jest.Mock = jest.fn();

class BotAccessErrorMock extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: jest.fn(),
  cors: jest.fn(async () => undefined),
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: () => true,
  applyBotRateLimit: () => true,
  applyAddressRateLimit: () => true,
  enforceBodySize: () => true,
}));

jest.mock("@/lib/security/rateLimit", () => ({
  __esModule: true,
  getClientIP: () => "127.0.0.1",
}));

jest.mock("@/lib/verifyJwt", () => ({
  __esModule: true,
  verifyJwt: verifyJwtMock,
  isBotJwt: isBotJwtMock,
}));

jest.mock("@/lib/auth/botKey", () => ({
  __esModule: true,
  parseScope: (scope: string) => JSON.parse(scope) as string[],
  scopeIncludes: (scopes: string[], required: string) => scopes.includes(required),
}));

jest.mock("@/lib/auth/botAccess", () => ({
  __esModule: true,
  BotAccessError: BotAccessErrorMock,
  assertBotWalletAccess: assertBotWalletAccessMock,
}));

jest.mock("@/server/api/auth", () => ({
  __esModule: true,
  assertWalletAccess: assertWalletAccessMock,
}));

jest.mock("@/lib/server/pinataUpload", () => ({
  __esModule: true,
  pinJsonLd: pinJsonLdMock,
  PinataUploadError: class extends Error {},
}));

jest.mock("@/lib/server/rationaleAnchor", () => ({
  __esModule: true,
  buildRationaleAnchor: jest.fn(),
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {
    botUser: { findUnique: findBotUserMock },
    ballot: { findUnique: findBallotMock, update: jest.fn() },
  },
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/ballotRationaleAnchor"));
});

const anchorRequest = () =>
  ({
    method: "POST",
    headers: makeBearerAuth(),
    body: { walletId: "wallet-1", ballotId: "ballot-1", proposalId: `${"a".repeat(64)}#0` },
  }) as unknown as NextApiRequest;

function asHuman() {
  verifyJwtMock.mockReturnValue({ address: "addr_test1qphuman" });
  isBotJwtMock.mockReturnValue(false);
}

beforeEach(() => {
  jest.clearAllMocks();
  verifyJwtMock.mockReturnValue(makeBotJwtPayload());
  isBotJwtMock.mockReturnValue(true);
  (findBotUserMock as any).mockResolvedValue({
    id: "bot-1",
    botKey: { scope: JSON.stringify(["ballot:write"]) },
  });
});

describe("ballotRationaleAnchor authorization", () => {
  it("answers a bot whose wallet does not exist with 404", async () => {
    (assertBotWalletAccessMock as any).mockRejectedValue(new BotAccessErrorMock(404, "Wallet not found"));
    const res = createMockResponse();

    await handler(anchorRequest(), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "Wallet not found" });
    expect(findBallotMock).not.toHaveBeenCalled();
  });

  it("answers a bot without a grant with 403", async () => {
    (assertBotWalletAccessMock as any).mockRejectedValue(
      new BotAccessErrorMock(403, "Bot not allowed for this wallet"),
    );
    const res = createMockResponse();

    await handler(anchorRequest(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Bot not allowed for this wallet" });
  });

  it("answers a human who is neither signer nor owner with 403", async () => {
    asHuman();
    (assertWalletAccessMock as any).mockRejectedValue(
      Object.assign(new Error("Not authorized for this wallet"), { code: "FORBIDDEN" }),
    );
    const res = createMockResponse();

    await handler(anchorRequest(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Not authorized for this wallet" });
  });

  it("answers a human's unknown wallet with 404", async () => {
    asHuman();
    (assertWalletAccessMock as any).mockRejectedValue(
      Object.assign(new Error("Wallet not found"), { code: "NOT_FOUND" }),
    );
    const res = createMockResponse();

    await handler(anchorRequest(), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "Wallet not found" });
  });

  it.each([
    ["bot", () => assertBotWalletAccessMock],
    ["human", () => (asHuman(), assertWalletAccessMock)],
  ])(
    "answers a database failure in the %s access check with 500 and pins nothing",
    async (_who, failingCheck) => {
      const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
      (failingCheck() as any).mockRejectedValue(
        new Error("Can't reach database server at `db.internal.example:5432`"),
      );
      const res = createMockResponse();

      await handler(anchorRequest(), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: "Internal server error" });
      expect(findBallotMock).not.toHaveBeenCalled();
      expect(pinJsonLdMock).not.toHaveBeenCalled();
      consoleError.mockRestore();
    },
  );
});
