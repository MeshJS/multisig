import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { BOT_TEST_ADDRESS, createMockResponse, makeBearerAuth, makeBotJwtPayload } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => boolean>();
const applyBotRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, botId: string) => boolean>();
const enforceBodySizeMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, maxBytes: number) => boolean>();
const verifyJwtMock: jest.Mock = jest.fn();
const isBotJwtMock: jest.Mock = jest.fn();
const getBotWalletAccessMock: jest.Mock = jest.fn();
const resolvePaymentKeyHashMock: jest.Mock = jest.fn();
const calculateTxHashMock: jest.Mock = jest.fn();
const createVkeyWitnessFromHexMock: jest.Mock = jest.fn();
const addUniqueVkeyWitnessToTxMock: jest.Mock = jest.fn();
const shouldSubmitMultisigTxMock: jest.Mock = jest.fn();
const submitTxWithScriptRecoveryMock: jest.Mock = jest.fn();
const findWalletMock: jest.Mock = jest.fn();
const findTransactionMock: jest.Mock = jest.fn();
const updateManyTransactionMock: jest.Mock = jest.fn();
const enqueueThresholdReachedMock: jest.Mock = jest.fn();
const auditPendingTxForProxyWalletMock: jest.Mock = jest.fn();

jest.mock("@/lib/server/proxyAuthTokenAudit", () => ({
  __esModule: true,
  auditPendingTxForProxyWallet: auditPendingTxForProxyWalletMock,
}));

jest.mock("@/lib/notifications/center", () => ({
  __esModule: true,
  enqueueThresholdReachedNotifications: enqueueThresholdReachedMock,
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

jest.mock("@/lib/auth/botAccess", () => ({
  BotAccessError: class extends Error { constructor(public status: number, message: string) { super(message); } },
  __esModule: true,
  getBotWalletAccess: getBotWalletAccessMock,
}));

jest.mock("@meshsdk/core", () => ({
  __esModule: true,
  resolvePaymentKeyHash: resolvePaymentKeyHashMock,
}));

jest.mock("@meshsdk/core-cst", () => ({
  __esModule: true,
  resolveTxHash: calculateTxHashMock,
}));
jest.mock("@/utils/transactionReadiness", () => ({ transactionReadiness: jest.fn(async () => ({ ready: true })) }));

jest.mock("@/utils/txSignUtils", () => ({
  __esModule: true,
  createVkeyWitnessFromHex: createVkeyWitnessFromHexMock,
  addUniqueVkeyWitnessToTx: addUniqueVkeyWitnessToTxMock,
  shouldSubmitMultisigTx: shouldSubmitMultisigTxMock,
  submitTxWithScriptRecovery: submitTxWithScriptRecoveryMock,
}));

jest.mock("@/lib/server/koios/submission", () => ({
  __esModule: true,
  getKoiosSubmitter: () => ({ submitTx: jest.fn() }),
}));

jest.mock("@/utils/multisigSDK", () => ({
  __esModule: true,
  addressToNetwork: () => 0,
  stakeKeyHash: jest.fn(),
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {
    wallet: { findUnique: findWalletMock },
    transaction: {
      findUnique: findTransactionMock,
      updateMany: updateManyTransactionMock,
    },
  },
}));

jest.mock("@/server/api/root", () => ({
  __esModule: true,
  createCaller: () => ({ wallet: { getWallet: jest.fn() } }),
}));

jest.mock("@/lib/security/rateLimit", () => ({
  __esModule: true,
  getClientIP: () => "127.0.0.1",
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

function makeWitnessRecord() {
  return {
    vkey: () => ({
      public_key: () => ({
        hash: () => ({ to_bytes: () => Buffer.from("a1b2c3d4", "hex") }),
        to_bech32: () => "bech32",
      }),
    }),
    signature: () => ({ to_bytes: () => Buffer.from("ff", "hex") }),
  };
}

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/signTransaction"));
});

beforeEach(() => {
  jest.clearAllMocks();
  applyRateLimitMock.mockReturnValue(true);
  applyBotRateLimitMock.mockReturnValue(true);
  enforceBodySizeMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
  verifyJwtMock.mockReturnValue(makeBotJwtPayload());
  isBotJwtMock.mockReturnValue(true);
  (getBotWalletAccessMock as any).mockResolvedValue({ allowed: true, role: "cosigner" });
  (findWalletMock as any).mockResolvedValue({
    id: "wallet-1",
    signersAddresses: [BOT_TEST_ADDRESS],
    numRequiredSigners: 2,
    type: "atLeast",
  });
  // mockReset (not just clear) so a test that returns early does not leave the
  // second once-value queued for the next test.
  findTransactionMock.mockReset();
  (findTransactionMock as any)
    .mockResolvedValueOnce({
      id: "tx-1",
      walletId: "wallet-1",
      state: 0,
      signedAddresses: [],
      rejectedAddresses: [],
      txCbor: "deadbeef",
      txJson: "{}",
      txHash: null,
    })
    .mockResolvedValueOnce({
      id: "tx-1",
      state: 0,
      signedAddresses: [BOT_TEST_ADDRESS],
      rejectedAddresses: [],
      txCbor: "deadbeef-merged",
      txJson: "{\"multisig\":{\"state\":0}}",
      txHash: null,
    });
  resolvePaymentKeyHashMock.mockReturnValue("a1b2c3d4");
  calculateTxHashMock.mockReturnValue("ff".repeat(32));
  createVkeyWitnessFromHexMock.mockReturnValue({
    publicKey: { verify: () => true },
    signature: {},
    witness: {},
    keyHashHex: "a1b2c3d4",
  });
  addUniqueVkeyWitnessToTxMock.mockReturnValue({
    txHex: "deadbeef-merged",
    witnessAdded: true,
    vkeyWitnesses: { len: () => 1, get: () => makeWitnessRecord() },
  });
  shouldSubmitMultisigTxMock.mockReturnValue(false);
  (submitTxWithScriptRecoveryMock as any).mockResolvedValue({
    txHash: "hash",
    txHex: "deadbeef-merged",
  });
  (updateManyTransactionMock as any).mockResolvedValue({ count: 1 });
  (enqueueThresholdReachedMock as any).mockResolvedValue([]);
  (auditPendingTxForProxyWalletMock as any).mockResolvedValue(null);
});

describe("signTransaction bot API", () => {
  it("hands the before/after signer sets to the threshold notifier", async () => {
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        transactionId: "tx-1",
        address: BOT_TEST_ADDRESS,
        signature: "aa".repeat(64),
        key: "bb".repeat(64),
        broadcast: false,
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(enqueueThresholdReachedMock).toHaveBeenCalledTimes(1);
    expect(enqueueThresholdReachedMock.mock.calls[0]![1]).toMatchObject({
      resourceType: "transaction",
      resourceId: "tx-1",
      previousSignedAddresses: [],
      signedAddresses: [BOT_TEST_ADDRESS],
      actorAddress: BOT_TEST_ADDRESS,
      txHash: null,
    });
  });

  it("still records the witness when the threshold notifier throws", async () => {
    (enqueueThresholdReachedMock as any).mockRejectedValueOnce(new Error("boom"));
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        transactionId: "tx-1",
        address: BOT_TEST_ADDRESS,
        signature: "aa".repeat(64),
        key: "bb".repeat(64),
        broadcast: false,
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("returns 403 when bot is not cosigner", async () => {
    (getBotWalletAccessMock as any).mockResolvedValue({ allowed: true, role: "observer" });
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        transactionId: "tx-1",
        address: BOT_TEST_ADDRESS,
        signature: "aa".repeat(64),
        key: "bb".repeat(64),
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it("refuses to add a witness when the proxy auth-token audit fails", async () => {
    (auditPendingTxForProxyWalletMock as any).mockResolvedValue(
      "Transaction moves a proxy auth token away from the wallet address: output #1",
    );
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        transactionId: "tx-1",
        address: BOT_TEST_ADDRESS,
        signature: "aa".repeat(64),
        key: "bb".repeat(64),
        broadcast: false,
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);

    expect(auditPendingTxForProxyWalletMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        wallet: expect.objectContaining({ id: "wallet-1" }),
        signerAddress: BOT_TEST_ADDRESS,
        txCbor: "deadbeef",
        context: "signTransaction",
      }),
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      error: "Transaction moves a proxy auth token away from the wallet address: output #1",
    });
    // Refused before any witness work or persistence.
    expect(createVkeyWitnessFromHexMock).not.toHaveBeenCalled();
    expect(updateManyTransactionMock).not.toHaveBeenCalled();
  });

  it("records bot witness on happy path", async () => {
    const req = {
      method: "POST",
      headers: makeBearerAuth(),
      body: {
        walletId: "wallet-1",
        transactionId: "tx-1",
        address: BOT_TEST_ADDRESS,
        signature: "aa".repeat(64),
        key: "bb".repeat(64),
        broadcast: false,
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();
    await handler(req, res);
    expect(updateManyTransactionMock).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      submitted: false,
    }));
  });
});
