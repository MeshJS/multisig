import { KoiosError } from "@/lib/koios/contracts";
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { BOT_TEST_ADDRESS, createMockResponse, makeBearerAuth, makeBotJwtPayload } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => boolean>();
const applyBotRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, botId: string) => boolean>();
const verifyJwtMock: jest.Mock = jest.fn();
const isBotJwtMock: jest.Mock = jest.fn();
const getBotWalletAccessMock: jest.Mock = jest.fn();
const assertBotWalletAccessMock: jest.Mock = jest.fn();
const findPendingTransactionsMock: jest.Mock = jest.fn();
const findProxiesMock: jest.Mock = jest.fn();
const buildMultisigWalletMock: jest.Mock = jest.fn();
const addressToNetworkMock: jest.Mock = jest.fn();
const getProviderMock: jest.Mock = jest.fn();
const cachedFetchAddressUTxOsMock: jest.Mock = jest.fn();
const fetchAddressUTxOsMock: jest.Mock = jest.fn();
const serializeNativeScriptMock: jest.Mock = jest.fn();
const decodeNativeScriptFromCborMock: jest.Mock = jest.fn();
const decodedToNativeScriptMock: jest.Mock = jest.fn();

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

jest.mock("@/lib/auth/botAccess", () => ({
  BotAccessError: class extends Error { constructor(public status: number, message: string) { super(message); } },
  __esModule: true,
  getBotWalletAccess: getBotWalletAccessMock,
  assertBotWalletAccess: assertBotWalletAccessMock,
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {
    transaction: { findMany: findPendingTransactionsMock },
    proxy: { findMany: findProxiesMock },
  },
}));

jest.mock("@/utils/common", () => ({
  __esModule: true,
  buildMultisigWallet: buildMultisigWalletMock,
}));

jest.mock("@/utils/multisigSDK", () => ({
  __esModule: true,
  addressToNetwork: addressToNetworkMock,
}));

jest.mock("@/utils/get-provider", () => ({
  __esModule: true,
  getProvider: getProviderMock,
}));

jest.mock("@/utils/blockchain-cache", () => ({
  __esModule: true,
  cachedFetchAddressUTxOs: cachedFetchAddressUTxOsMock,
}));

jest.mock("@/utils/nativeScriptUtils", () => ({
  __esModule: true,
  decodeNativeScriptFromCbor: decodeNativeScriptFromCborMock,
  decodedToNativeScript: decodedToNativeScriptMock,
}));

jest.mock("@meshsdk/core", () => ({
  __esModule: true,
  serializeNativeScript: serializeNativeScriptMock,
}));

jest.mock("@/server/api/root", () => ({
  __esModule: true,
  createCaller: () => ({
    transaction: { getPendingTransactions: jest.fn() },
    wallet: { getWallet: jest.fn() },
  }),
}));

jest.mock("@/lib/security/rateLimit", () => ({
  __esModule: true,
  getClientIP: () => "127.0.0.1",
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/freeUtxos"));
});

beforeEach(() => {
  jest.clearAllMocks();
  applyRateLimitMock.mockReturnValue(true);
  applyBotRateLimitMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
  verifyJwtMock.mockReturnValue(makeBotJwtPayload());
  isBotJwtMock.mockReturnValue(true);
  (getBotWalletAccessMock as any).mockResolvedValue({ allowed: true, role: "cosigner" });
  (findPendingTransactionsMock as any).mockResolvedValue([]);
  (findProxiesMock as any).mockResolvedValue([]);
  (assertBotWalletAccessMock as any).mockResolvedValue({ wallet: { id: "wallet-1" }, role: "cosigner" });
  buildMultisigWalletMock.mockReturnValue({
    getScript: () => ({ address: "addr_test1walletscript" }),
  });
  decodeNativeScriptFromCborMock.mockReturnValue({ any: "decoded" });
  decodedToNativeScriptMock.mockReturnValue({ type: "all", scripts: [] });
  serializeNativeScriptMock.mockReturnValue({ address: "addr_test1canonicalwalletscript" });
  addressToNetworkMock.mockReturnValue(0);
  (fetchAddressUTxOsMock as any).mockResolvedValue([{ input: { txHash: "direct", outputIndex: 1 } }]);
  getProviderMock.mockReturnValue({ get: jest.fn(), fetchAddressUTxOs: fetchAddressUTxOsMock });
  (cachedFetchAddressUTxOsMock as any).mockResolvedValue([
    { input: { txHash: "a", outputIndex: 0 } },
  ]);
});

describe("freeUtxos bot API", () => {
  it("returns 403 when bot lacks wallet access", async () => {
    (getBotWalletAccessMock as any).mockResolvedValue({ allowed: false });
    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it("returns free utxos for authorized bot", async () => {
    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);
    expect(cachedFetchAddressUTxOsMock).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([
      { input: { txHash: "a", outputIndex: 0 }, authToken: false, authTokenId: null },
    ]);
  });

  it("flags UTxOs that carry a proxy auth token (every proxy row, active or not)", async () => {
    const policy = "d".repeat(56);
    (findProxiesMock as any).mockResolvedValue([{ authTokenId: policy }]);
    (cachedFetchAddressUTxOsMock as any).mockResolvedValue([
      {
        input: { txHash: "tok", outputIndex: 0 },
        output: { address: "addr_test1walletscript", amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: policy, quantity: "1" }] },
      },
      {
        input: { txHash: "ada", outputIndex: 1 },
        output: { address: "addr_test1walletscript", amount: [{ unit: "lovelace", quantity: "5000000" }] },
      },
    ]);
    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    // No isActive filter: the DB flag must not hide a token policy that still
    // exists on-chain from coin-selecting callers.
    expect(findProxiesMock).toHaveBeenCalledWith({
      where: { walletId: "wallet-1" },
      select: { authTokenId: true },
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([
      expect.objectContaining({ input: { txHash: "tok", outputIndex: 0 }, authToken: true, authTokenId: policy }),
      expect.objectContaining({ input: { txHash: "ada", outputIndex: 1 }, authToken: false, authTokenId: null }),
    ]);
  });

  it("falls back to direct provider fetch when cached UTxO lookup fails", async () => {
    (cachedFetchAddressUTxOsMock as any).mockRejectedValue(new Error("incremental cache unavailable"));
    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(fetchAddressUTxOsMock).toHaveBeenCalledWith("addr_test1walletscript");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([
      { input: { txHash: "direct", outputIndex: 1 }, authToken: false, authTokenId: null },
    ]);
  });

  it("returns an empty array when the provider has no UTxOs for the script address", async () => {
    (cachedFetchAddressUTxOsMock as any).mockRejectedValue(new KoiosError(404));
    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it("falls back to canonical scriptCbor when multisig wallet is unavailable", async () => {
    buildMultisigWalletMock.mockReturnValue(undefined);
    (assertBotWalletAccessMock as any).mockResolvedValue({
      wallet: {
        id: "wallet-1",
        scriptCbor: "canonical-cbor",
        signersAddresses: [BOT_TEST_ADDRESS],
        stakeCredentialHash: null,
      },
      role: "cosigner",
    });

    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(decodeNativeScriptFromCborMock).toHaveBeenCalledWith("canonical-cbor");
    expect(serializeNativeScriptMock).toHaveBeenCalled();
    expect(cachedFetchAddressUTxOsMock).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("returns clear 500 when canonical script fallback cannot decode", async () => {
    buildMultisigWalletMock.mockReturnValue(undefined);
    decodeNativeScriptFromCborMock.mockImplementation(() => {
      throw new Error("invalid canonical cbor");
    });
    (assertBotWalletAccessMock as any).mockResolvedValue({
      wallet: {
        id: "wallet-1",
        scriptCbor: "broken-cbor",
        signersAddresses: [BOT_TEST_ADDRESS],
        stakeCredentialHash: null,
      },
      role: "cosigner",
    });

    const req = {
      method: "GET",
      headers: makeBearerAuth(),
      query: { walletId: "wallet-1", address: BOT_TEST_ADDRESS },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Wallet script address resolution failed: invalid canonical cbor",
    });
  });
});
