import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse, makeBearerAuth, makeBotJwtPayload } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => boolean>();
const applyBotRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, botId: string) => boolean>();
const enforceBodySizeMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, maxBytes: number) => boolean>();
const verifyJwtMock: jest.Mock = jest.fn();
const isBotJwtMock: jest.Mock = jest.fn();
const authorizeWalletSignerForV1TxMock: jest.Mock = jest.fn();
const resolveUtxoRefsFromChainMock: jest.Mock = jest.fn();
const resolveCollateralRefFromChainMock: jest.Mock = jest.fn();
const resolveServerWalletMock: jest.Mock = jest.fn();
const buildProxySetupTxMock: jest.Mock = jest.fn();
const createPendingMultisigTransactionMock: jest.Mock = jest.fn();
const completeTxWithFreshCostModelsMock: jest.Mock = jest.fn();
const completeMock: jest.Mock = jest.fn();
const getTxBuilderMock: jest.Mock = jest.fn();
const auditBuiltProxyTxMock: jest.Mock = jest.fn();

jest.mock("@/lib/server/proxyAuthTokenAudit", () => ({
  __esModule: true,
  auditBuiltProxyTx: auditBuiltProxyTxMock,
}));

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: addCorsHeadersMock,
  cors: corsMock,
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: applyRateLimitMock,
  applyBotRateLimit: applyBotRateLimitMock,
  enforceBodySize: enforceBodySizeMock,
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

jest.mock("@/lib/server/v1WalletAuth", () => ({
  __esModule: true,
  authorizeWalletSignerForV1Tx: authorizeWalletSignerForV1TxMock,
}));

jest.mock("@/lib/server/walletScriptAddress", () => ({
  __esModule: true,
  resolveServerWallet: resolveServerWalletMock,
}));

jest.mock("@/lib/server/resolveUtxoRefsFromChain", () => ({
  __esModule: true,
  resolveUtxoRefsFromChain: resolveUtxoRefsFromChainMock,
}));

jest.mock("@/lib/server/proxyUtxos", () => ({
  __esModule: true,
  resolveCollateralRefFromChain: resolveCollateralRefFromChainMock,
}));

jest.mock("@/lib/server/createPendingMultisigTransaction", () => ({
  __esModule: true,
  createPendingMultisigTransaction: createPendingMultisigTransactionMock,
}));

jest.mock("@/lib/server/completeTxWithFreshCostModels", () => ({
  __esModule: true,
  completeTxWithFreshCostModels: completeTxWithFreshCostModelsMock,
}));

jest.mock("@/utils/get-tx-builder", () => ({
  __esModule: true,
  getTxBuilder: getTxBuilderMock,
}));

jest.mock("@/lib/server/proxyTxBuilders", () => ({
  __esModule: true,
  DEFAULT_PROXY_SETUP_LOVELACE: "1000000",
  buildProxySetupTx: buildProxySetupTxMock,
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/proxySetup"));
});

beforeEach(() => {
  jest.clearAllMocks();
  applyRateLimitMock.mockReturnValue(true);
  applyBotRateLimitMock.mockReturnValue(true);
  enforceBodySizeMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
  verifyJwtMock.mockReturnValue(makeBotJwtPayload());
  isBotJwtMock.mockReturnValue(true);
  (authorizeWalletSignerForV1TxMock as any).mockResolvedValue({
    wallet: { scriptCbor: "script", numRequiredSigners: 2, type: "all" },
  });
  resolveServerWalletMock.mockReturnValue({ address: "addr_test_wallet_script", scriptCbor: "script" });
  (resolveUtxoRefsFromChainMock as any).mockResolvedValue({ utxos: [{ input: { txHash: "aa", outputIndex: 0 } }] });
  (resolveCollateralRefFromChainMock as any).mockResolvedValue({ collateral: { input: { txHash: "bb", outputIndex: 1 } } });
  buildProxySetupTxMock.mockReturnValue({
    proxyAddress: "addr_test_proxy",
    authTokenId: "policy",
    paramUtxo: { txHash: "aa", outputIndex: 0 },
  });
  (completeMock as any).mockResolvedValue("tx-cbor");
  const txBuilder = { complete: completeMock, meshTxBuilderBody: {} };
  getTxBuilderMock.mockReturnValue(txBuilder);
  (completeTxWithFreshCostModelsMock as any).mockResolvedValue("fresh-tx-cbor");
  (createPendingMultisigTransactionMock as any).mockResolvedValue({ id: "tx-1" });
  auditBuiltProxyTxMock.mockReturnValue(null);
});

describe("proxySetup bot API", () => {
  it("audits the finished CBOR for auth-token outputs and refuses to persist on failure", async () => {
    auditBuiltProxyTxMock.mockReturnValue("Transaction moves a proxy auth token away from the wallet address: x");
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        address: makeBotJwtPayload().address,
        utxoRefs: [{ txHash: "aa", outputIndex: 0 }],
        collateralRef: { txHash: "bb", outputIndex: 1 },
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(auditBuiltProxyTxMock).toHaveBeenCalledWith({
      txCbor: "fresh-tx-cbor",
      authTokenIds: ["policy"],
      walletAddress: "addr_test_wallet_script",
      context: "proxySetup",
    });
    expect(res.status).toHaveBeenCalledWith(500);
    expect(createPendingMultisigTransactionMock).not.toHaveBeenCalled();
  });

  it("rejects invalid initialProxyLovelace before resolving UTxOs", async () => {
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        address: makeBotJwtPayload().address,
        utxoRefs: [{ txHash: "aa", outputIndex: 0 }],
        collateralRef: { txHash: "bb", outputIndex: 1 },
        initialProxyLovelace: "0",
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(resolveUtxoRefsFromChainMock).not.toHaveBeenCalled();
  });

  it("passes valid initialProxyLovelace to the setup builder", async () => {
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        address: makeBotJwtPayload().address,
        utxoRefs: [{ txHash: "aa", outputIndex: 0 }],
        collateralRef: { txHash: "bb", outputIndex: 1 },
        initialProxyLovelace: "5000000",
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(resolveCollateralRefFromChainMock).toHaveBeenCalledWith(
      expect.objectContaining({
        collateralRef: { txHash: "bb", outputIndex: 1 },
        expectedAddress: makeBotJwtPayload().address,
      }),
    );
    expect(buildProxySetupTxMock).toHaveBeenCalledWith(
      expect.objectContaining({
        initialProxyLovelace: "5000000",
        multisigScriptCbor: "script",
      }),
    );
    expect(createPendingMultisigTransactionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        proposerAddress: makeBotJwtPayload().address,
        txCbor: "fresh-tx-cbor",
        initialSignedAddresses: [],
      }),
    );
    expect(completeTxWithFreshCostModelsMock).toHaveBeenCalledWith(
      getTxBuilderMock.mock.results[0]?.value,
      0,
    );
    expect(completeMock).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
  });
});
