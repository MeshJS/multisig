import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse, makeBearerAuth, makeBotJwtPayload } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => boolean>();
const applyBotRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, botId: string) => boolean>();
const verifyJwtMock: jest.Mock = jest.fn();
const isBotJwtMock: jest.Mock = jest.fn();
const authorizeProxyReadForV1Mock = jest.fn<() => Promise<void>>();
const loadActiveProxyForWalletMock: jest.Mock = jest.fn();
const deriveProxyScriptsMock: jest.Mock = jest.fn();

const proxy = {
  id: "proxy-1",
  walletId: "wallet-1",
  proxyAddress: "addr_test_proxy",
  authTokenId: "policy",
  paramUtxo: JSON.stringify({ txHash: "aa", outputIndex: 0 }),
  isActive: true,
};

const dRepId = "drep1yvqpz8rr998hlnu8h7egs2hn3rf54ldesgavpw7v0c794ugsac6d8";

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: addCorsHeadersMock,
  cors: corsMock,
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: applyRateLimitMock,
  applyBotRateLimit: applyBotRateLimitMock,
}));

jest.mock("@/lib/verifyJwt", () => ({
  __esModule: true,
  verifyJwt: verifyJwtMock,
  isBotJwt: isBotJwtMock,
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {},
}));

jest.mock("@/lib/server/proxyAccess", () => ({
  __esModule: true,
  authorizeProxyReadForV1: authorizeProxyReadForV1Mock,
  loadActiveProxyForWallet: loadActiveProxyForWalletMock,
}));

jest.mock("@/lib/server/proxyTxBuilders", () => ({
  __esModule: true,
  deriveProxyScripts: deriveProxyScriptsMock,
  proxyStakeCredentialFromAddress: () => ({ kind: "self" }),
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/proxyDRepInfo"));
});

beforeEach(() => {
  jest.clearAllMocks();
  applyRateLimitMock.mockReturnValue(true);
  applyBotRateLimitMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
  verifyJwtMock.mockReturnValue(makeBotJwtPayload());
  isBotJwtMock.mockReturnValue(true);
  (authorizeProxyReadForV1Mock as any).mockResolvedValue({ wallet: { id: "wallet-1" } });
  (loadActiveProxyForWalletMock as any).mockResolvedValue(proxy);
  deriveProxyScriptsMock.mockReturnValue({
    authTokenId: proxy.authTokenId,
    proxyAddress: proxy.proxyAddress,
    dRepId,
  });
  global.fetch = jest.fn(async () => Response.json([{
    drep_id: dRepId, hex: "00111c63294f7fcf87bfb2882af388d34afdb9823ac0bbcc7e3c5af1",
    has_script: true, drep_status: "registered", active: false, expires_epoch_no: 300, amount: "0",
  }]));
});

function infoRequest(query: Record<string, unknown> = {}): NextApiRequest {
  return {
    method: "GET",
    headers: makeBearerAuth(),
    query: {
      walletId: "wallet-1",
      address: makeBotJwtPayload().address,
      proxyId: proxy.id,
      ...query,
    },
  } as unknown as NextApiRequest;
}

describe("proxyDRepInfo API", () => {
  it("returns active proxy DRep status", async () => {
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("https://preprod.koios.rest/api/v1/drep_info?"),
      expect.objectContaining({ body: JSON.stringify({ _drep_ids: [dRepId] }) }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ active: true, dRepId });
  });

  it("returns inactive when Koios reports the DRep is not found", async () => {
    global.fetch = jest.fn(async () => Response.json([]));
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ active: false, dRepId });
  });

  it("rejects unauthorized proxy reads", async () => {
    authorizeProxyReadForV1Mock.mockRejectedValueOnce(Object.assign(new Error("Not authorized for this wallet"), { code: "FORBIDDEN" }));
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Not authorized for this wallet" });
  });

  it("answers a database failure during authorization with 500, not 403 and the driver's message", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    authorizeProxyReadForV1Mock.mockRejectedValueOnce(
      new Error("Can't reach database server at `db.internal.example:5432`"),
    );
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal server error" });
    expect(loadActiveProxyForWalletMock).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("answers 404 when the wallet has no such active proxy", async () => {
    (loadActiveProxyForWalletMock as any).mockRejectedValueOnce(
      Object.assign(new Error("Active proxy not found for this wallet"), { code: "NOT_FOUND" }),
    );
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "Active proxy not found for this wallet" });
  });

  it("answers a database failure during the proxy lookup with 500, not 404", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    (loadActiveProxyForWalletMock as any).mockRejectedValueOnce(new Error("Timed out fetching a new connection from the pool"));
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal server error" });
    expect(global.fetch).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("rejects stored proxy metadata mismatches", async () => {
    deriveProxyScriptsMock.mockReturnValueOnce({
      authTokenId: "different-policy",
      proxyAddress: proxy.proxyAddress,
      dRepId,
    });
    const res = createMockResponse();

    await handler(infoRequest(), res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: "Stored proxy metadata does not match derived scripts" });
  });
});
