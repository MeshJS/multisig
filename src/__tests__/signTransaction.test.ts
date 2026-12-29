import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { NextApiRequest, NextApiResponse } from 'next';

const addCorsCacheBustingHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();

jest.unstable_mockModule(
  '@/lib/cors',
  () => ({
    __esModule: true,
    addCorsCacheBustingHeaders: addCorsCacheBustingHeadersMock,
    cors: corsMock,
  }),
);

type JwtPayloadLike = { address: string; botId?: string; type?: string };
const verifyJwtMock = jest.fn<(token: string | undefined) => JwtPayloadLike | null>();
const isBotJwtMock = jest.fn<(payload: JwtPayloadLike) => boolean>(
  (payload) => Boolean(payload && (payload as JwtPayloadLike).type === "bot"),
);

jest.unstable_mockModule(
  '@/lib/verifyJwt',
  () => ({
    __esModule: true,
    verifyJwt: verifyJwtMock,
    isBotJwt: isBotJwtMock,
  }),
);

const applyRateLimitMock = jest.fn<
  (req: NextApiRequest, res: NextApiResponse, options?: unknown) => boolean
>();
const applyStrictRateLimitMock = jest.fn<
  (req: NextApiRequest, res: NextApiResponse, options?: unknown) => boolean
>();
const applyBotRateLimitMock = jest.fn<
  (req: NextApiRequest, res: NextApiResponse, botId: string, maxRequests?: number) => boolean
>();
const enforceBodySizeMock = jest.fn<
  (req: NextApiRequest, res: NextApiResponse, maxBytes: number) => boolean
>();

jest.unstable_mockModule(
  '@/lib/security/requestGuards',
  () => ({
    __esModule: true,
    applyRateLimit: applyRateLimitMock,
    applyStrictRateLimit: applyStrictRateLimitMock,
    applyBotRateLimit: applyBotRateLimitMock,
    enforceBodySize: enforceBodySizeMock,
    isBodyTooLarge: jest.fn(() => false),
  }),
);

const getClientIPMock = jest.fn<(req: NextApiRequest) => string>();

jest.unstable_mockModule(
  '@/lib/security/rateLimit',
  () => ({
    __esModule: true,
    getClientIP: getClientIPMock,
  }),
);

const createCallerMock = jest.fn();

jest.unstable_mockModule(
  '@/server/api/root',
  () => ({
    __esModule: true,
    createCaller: createCallerMock,
  }),
);

const dbTransactionFindUniqueMock = jest.fn<(args: unknown) => Promise<unknown>>();
const dbTransactionUpdateManyMock = jest.fn<
  (args: {
    where: unknown;
    data: unknown;
  }) => Promise<{ count: number }>
>();

// A submitted transaction flips any task-payout links to Paid
// (src/lib/task-payout/sync.ts); the handler must reach that table without
// logging, or the "no console.error" assertions below fail.
const dbTaskPayoutUpdateManyMock = jest.fn<(args: unknown) => Promise<{ count: number }>>();

const dbMock = {
  transaction: {
    findUnique: dbTransactionFindUniqueMock,
    updateMany: dbTransactionUpdateManyMock,
  },
  taskPayout: {
    updateMany: dbTaskPayoutUpdateManyMock,
  },
};

jest.unstable_mockModule(
  '@/server/db',
  () => ({
    __esModule: true,
    db: dbMock,
  }),
);

const getProviderMock = jest.fn<(network: number) => unknown>();

jest.unstable_mockModule(
  '@/lib/server/koios/submission',
  () => ({
    __esModule: true,
    getKoiosSubmitter: getProviderMock,
  }),
);

const addressToNetworkMock = jest.fn<(address: string) => number>();

jest.unstable_mockModule(
  '@/utils/multisigSDK',
  () => ({
    __esModule: true,
    addressToNetwork: addressToNetworkMock,
    stakeKeyHash: jest.fn(),
  }),
);

const shouldSubmitMultisigTxMock = jest.fn<
  (wallet: unknown, signedAddressesCount: number) => boolean
>();
const submitTxWithScriptRecoveryMock = jest.fn<
  (args: { txHex: string; submitter: { submitTx: (txHex: string) => Promise<string> } }) => Promise<{ txHash: string; txHex: string; repaired: boolean }>
>();
const createVkeyWitnessFromHexMock = jest.fn<
  (keyHex: string, signatureHex: string) => {
    publicKey: MockPublicKey;
    signature: MockEd25519Signature;
    witness: MockVkeywitness;
    keyHashHex: string;
  }
>();
const addUniqueVkeyWitnessToTxMock = jest.fn<
  (originalTxHex: string, witnessToAdd: MockVkeywitness) => {
    txHex: string;
    witnessAdded: boolean;
    vkeyWitnesses: MockVkeywitnesses;
  }
>();

jest.unstable_mockModule(
  '@/utils/txSignUtils',
  () => ({
    __esModule: true,
    createVkeyWitnessFromHex: createVkeyWitnessFromHexMock,
    addUniqueVkeyWitnessToTx: addUniqueVkeyWitnessToTxMock,
    shouldSubmitMultisigTx: shouldSubmitMultisigTxMock,
    submitTxWithScriptRecovery: submitTxWithScriptRecoveryMock,
  }),
);

// Proxy auth-token pre-sign audit: no active proxies in these fixtures, so it is a
// no-op. Mocked so the handler does not pull CSL/Mesh into this ESM-mocked module graph.
const auditPendingTxForProxyWalletMock = jest.fn<
  (db: unknown, args: unknown) => Promise<string | null>
>();

jest.unstable_mockModule(
  '@/lib/server/proxyAuthTokenAudit',
  () => ({
    __esModule: true,
    auditPendingTxForProxyWallet: auditPendingTxForProxyWalletMock,
  }),
);

const resolvePaymentKeyHashMock = jest.fn<(address: string) => string>();

jest.unstable_mockModule(
  '@meshsdk/core',
  () => ({
    __esModule: true,
    resolvePaymentKeyHash: resolvePaymentKeyHashMock,
  }),
);

const witnessKeyHashHex = '00112233';

class MockEd25519Signature {
  constructor(public hex: string) {}

  static from_hex(hex: string) {
    return new MockEd25519Signature(hex);
  }

  to_bytes() {
    return Buffer.from(this.hex, 'hex');
  }
}

class MockPublicKey {
  constructor(public hex: string) {}

  static from_hex(hex: string) {
    return new MockPublicKey(hex);
  }

  hash() {
    return {
      to_bytes: () => Buffer.from(witnessKeyHashHex, 'hex'),
    };
  }

  verify() {
    return true;
  }

  to_bech32() {
    return `mock_bech32_${this.hex.slice(0, 8)}`;
  }
}

class MockVkey {
  constructor(private readonly publicKey: MockPublicKey) {}

  static new(publicKey: MockPublicKey) {
    return new MockVkey(publicKey);
  }

  public_key() {
    return this.publicKey;
  }
}

class MockVkeywitness {
  constructor(
    private readonly vkeyInstance: MockVkey,
    private readonly signatureInstance: MockEd25519Signature,
  ) {}

  static new(vkey: MockVkey, signature: MockEd25519Signature) {
    return new MockVkeywitness(vkey, signature);
  }

  vkey() {
    return this.vkeyInstance;
  }

  signature() {
    return this.signatureInstance;
  }
}

class MockVkeywitnesses {
  private static lastItems: MockVkeywitness[] = [];

  static reset() {
    MockVkeywitnesses.lastItems = [];
  }

  private readonly items: MockVkeywitness[];

  constructor(items: MockVkeywitness[] = []) {
    this.items = [...items];
  }

  static new() {
    return new MockVkeywitnesses();
  }

  static from_bytes() {
    return new MockVkeywitnesses(MockVkeywitnesses.lastItems);
  }

  to_bytes() {
    MockVkeywitnesses.lastItems = [...this.items];
    return new Uint8Array();
  }

  len() {
    return this.items.length;
  }

  get(index: number) {
    return this.items[index];
  }

  add(item: MockVkeywitness) {
    this.items.push(item);
  }
}

class MockTransactionBody {
  constructor(private readonly bytes: Uint8Array) {}

  static from_bytes(bytes: Uint8Array) {
    return new MockTransactionBody(bytes);
  }

  to_bytes() {
    return this.bytes;
  }
}

class MockTransactionWitnessSet {
  constructor(private vkeysInstance: MockVkeywitnesses | undefined) {}

  static from_bytes() {
    return new MockTransactionWitnessSet(MockVkeywitnesses.from_bytes());
  }

  to_bytes() {
    return this.vkeysInstance?.to_bytes() ?? new Uint8Array();
  }

  vkeys() {
    return this.vkeysInstance;
  }

  set_vkeys(vkeys: MockVkeywitnesses) {
    this.vkeysInstance = vkeys;
  }
}

class MockTransaction {
  private isValid = true;

  constructor(
    private readonly bodyInstance: MockTransactionBody,
    private readonly witnessSetInstance: MockTransactionWitnessSet,
    private readonly auxData: unknown,
    private hexValue: string,
  ) {}

  static from_hex(hex: string) {
    const body = new MockTransactionBody(new Uint8Array([1, 2]));
    const witnessSet = new MockTransactionWitnessSet(MockVkeywitnesses.from_bytes());
    return new MockTransaction(body, witnessSet, { type: 'aux' }, hex);
  }

  static new(
    body: MockTransactionBody,
    witnessSet: MockTransactionWitnessSet,
    auxData: unknown,
  ) {
    return new MockTransaction(body, witnessSet, auxData, 'updated-tx-hex');
  }

  body() {
    return this.bodyInstance;
  }

  witness_set() {
    return this.witnessSetInstance;
  }

  auxiliary_data() {
    return this.auxData;
  }

  is_valid() {
    return this.isValid;
  }

  set_is_valid(value: boolean) {
    this.isValid = value;
  }

  to_hex() {
    return this.hexValue;
  }
}

const calculateTxHashMock = jest.fn<(hex: string) => string>();
const readinessMock = jest.fn<() => Promise<{ ready: boolean }>>();
jest.unstable_mockModule('@meshsdk/core-cst', () => ({ resolveTxHash: calculateTxHashMock }));
jest.unstable_mockModule('@/lib/server/walletScriptAddress', () => ({
  resolveServerWallet: (wallet: object) => ({ ...wallet, stakeScriptCbor: 'sdk-stake-script' }),
}));
jest.unstable_mockModule('@/utils/transactionReadiness', () => ({
  transactionReadiness: readinessMock,
  nativeScriptReadiness: () => ({ missingStakeKeyHashes: [] }),
}));

const cslMock = {
  Transaction: MockTransaction,
  TransactionBody: MockTransactionBody,
  TransactionWitnessSet: MockTransactionWitnessSet,
  PublicKey: MockPublicKey,
  Ed25519Signature: MockEd25519Signature,
  Vkey: MockVkey,
  Vkeywitness: MockVkeywitness,
  Vkeywitnesses: MockVkeywitnesses,
};

jest.unstable_mockModule(
  '@meshsdk/core-csl',
  () => ({
    __esModule: true,
    csl: cslMock,
    calculateTxHash: calculateTxHashMock,
  }),
);

const consoleErrorSpy = jest
  .spyOn(console, 'error')
  .mockImplementation(() => undefined);
const consoleWarnSpy = jest
  .spyOn(console, 'warn')
  .mockImplementation(() => undefined);

type ResponseMock = NextApiResponse & { statusCode?: number };

function createMockResponse(): ResponseMock {
  const res = {
    statusCode: undefined as number | undefined,
    status: jest.fn<(code: number) => NextApiResponse>(),
    json: jest.fn<(payload: unknown) => unknown>(),
    end: jest.fn<() => void>(),
    setHeader: jest.fn<(name: string, value: string) => void>(),
  };

  res.status.mockImplementation((code: number) => {
    res.statusCode = code;
    return res as unknown as NextApiResponse;
  });

  res.json.mockImplementation((payload: unknown) => payload);

  return res as unknown as ResponseMock;
}

const walletGetWalletMock = jest.fn<(args: unknown) => Promise<unknown>>();

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

beforeAll(async () => {
  ({ default: handler } = await import('../pages/api/v1/signTransaction'));
});

beforeEach(() => {
  jest.clearAllMocks();
  MockVkeywitnesses.reset();

  walletGetWalletMock.mockReset();
  dbTransactionFindUniqueMock.mockReset();
  dbTransactionUpdateManyMock.mockReset();
  dbTaskPayoutUpdateManyMock.mockReset();
  dbTaskPayoutUpdateManyMock.mockResolvedValue({ count: 0 });
  auditPendingTxForProxyWalletMock.mockReset();
  auditPendingTxForProxyWalletMock.mockResolvedValue(null);
  getProviderMock.mockReset();
  addressToNetworkMock.mockReset();
  shouldSubmitMultisigTxMock.mockReset();
  submitTxWithScriptRecoveryMock.mockReset();
  createVkeyWitnessFromHexMock.mockReset();
  addUniqueVkeyWitnessToTxMock.mockReset();
  resolvePaymentKeyHashMock.mockReset();
  calculateTxHashMock.mockReset();
  readinessMock.mockReset();
  readinessMock.mockResolvedValue({ ready: true });
  corsMock.mockReset();
  addCorsCacheBustingHeadersMock.mockReset();
  createCallerMock.mockReset();
  verifyJwtMock.mockReset();
  isBotJwtMock.mockReset();
  isBotJwtMock.mockImplementation(
    (payload) => Boolean(payload && (payload as JwtPayloadLike).type === "bot"),
  );
  applyRateLimitMock.mockReset();
  applyStrictRateLimitMock.mockReset();
  applyBotRateLimitMock.mockReset();
  applyBotRateLimitMock.mockReturnValue(true);
  applyStrictRateLimitMock.mockReturnValue(true);
  enforceBodySizeMock.mockReset();
  getClientIPMock.mockReset();

  corsMock.mockResolvedValue(undefined);
  addCorsCacheBustingHeadersMock.mockImplementation(() => {
    // no-op for tests
  });
  calculateTxHashMock.mockReturnValue('deadbeef');
  resolvePaymentKeyHashMock.mockReturnValue(witnessKeyHashHex);
  addressToNetworkMock.mockReturnValue(0);
  applyRateLimitMock.mockReturnValue(true);
  applyBotRateLimitMock.mockReturnValue(true);
  isBotJwtMock.mockReturnValue(false);
  enforceBodySizeMock.mockReturnValue(true);
  getClientIPMock.mockReturnValue('127.0.0.1');
  shouldSubmitMultisigTxMock.mockReturnValue(true);
  createVkeyWitnessFromHexMock.mockImplementation((keyHex, signatureHex) => {
    const publicKey = MockPublicKey.from_hex(keyHex);
    const signature = MockEd25519Signature.from_hex(signatureHex);
    const witness = MockVkeywitness.new(MockVkey.new(publicKey), signature);
    return {
      publicKey,
      signature,
      witness,
      keyHashHex: witnessKeyHashHex,
    };
  });
  addUniqueVkeyWitnessToTxMock.mockImplementation((originalTxHex, witnessToAdd) => {
    const mergedWitnesses = MockVkeywitnesses.from_bytes();
    const incomingKeyHash = Buffer.from(
      witnessToAdd.vkey().public_key().hash().to_bytes(),
    ).toString('hex').toLowerCase();

    const existingWitnessCount = mergedWitnesses.len();
    for (let i = 0; i < existingWitnessCount; i++) {
      const existingWitness = mergedWitnesses.get(i);
      if (!existingWitness) {
        continue;
      }
      const existingKeyHash = Buffer.from(
        existingWitness!.vkey().public_key().hash().to_bytes(),
      ).toString('hex').toLowerCase();

      if (existingKeyHash === incomingKeyHash) {
        return {
          txHex: originalTxHex,
          witnessAdded: false,
          vkeyWitnesses: mergedWitnesses,
        };
      }
    }

    mergedWitnesses.add(witnessToAdd);
    mergedWitnesses.to_bytes();

    return {
      txHex: 'updated-tx-hex',
      witnessAdded: true,
      vkeyWitnesses: mergedWitnesses,
    };
  });
  submitTxWithScriptRecoveryMock.mockImplementation(async ({ txHex, submitter }) => ({
    txHash: await submitter.submitTx(txHex),
    txHex,
    repaired: false,
  }));

  createCallerMock.mockReturnValue({
    wallet: { getWallet: walletGetWalletMock },
  });
});

afterEach(() => {
  consoleErrorSpy.mockClear();
  consoleWarnSpy.mockClear();
});

afterAll(() => {
  consoleErrorSpy.mockRestore();
  consoleWarnSpy.mockRestore();
});

describe('signTransaction API route', () => {
  it('persists an uncertain broadcast and only checks status on subsequent reads', async () => {
    const { SubmissionUnknown } = await import('@/lib/koios/transactions');
    const hash = 'ad'.repeat(32);
    const address = 'addr_test_member';
    const query = { walletId: 'wallet', transactionId: 'uncertain', address };
    const record = {
      id: query.transactionId, walletId: query.walletId, state: 0,
      signedAddresses: [] as string[], rejectedAddresses: [] as string[],
      txCbor: 'stored-tx-hex', txHash: null, txJson: '{}',
    };
    const saved = {
      ...record, signedAddresses: [address], txCbor: 'updated-tx-hex',
      txJson: JSON.stringify({ multisig: { submissionStatus: 'unknown', expectedTxHash: hash } }),
    };
    calculateTxHashMock.mockReturnValue(hash);
    verifyJwtMock.mockReturnValue({ address });
    walletGetWalletMock.mockResolvedValue({ id: 'wallet', type: 'any', numRequiredSigners: 1, signersAddresses: [address] });
    dbTransactionFindUniqueMock.mockResolvedValueOnce(record).mockResolvedValue(saved);
    dbTransactionUpdateManyMock.mockResolvedValue({ count: 1 });
    getProviderMock.mockReturnValue({ submitTx: jest.fn() });
    submitTxWithScriptRecoveryMock.mockRejectedValueOnce(new SubmissionUnknown(hash));
    const lookup = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]));
    const headers = { authorization: 'Bearer token' };
    const post = {
      method: 'POST', headers,
      body: { ...query, key: 'bb'.repeat(32), signature: 'aa'.repeat(64) },
    } as unknown as NextApiRequest;
    try {
      const res = createMockResponse();
      await handler(post, res);
      expect(res.statusCode).toBe(502);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        submitted: false, submissionStatus: 'unknown', expectedTxHash: hash,
      }));
      expect(dbTransactionUpdateManyMock).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          state: 0, signedAddresses: { set: [address] },
          txJson: expect.stringContaining(`"expectedTxHash":"${hash}"`),
        }),
      }));
      const status = createMockResponse();
      await handler({ method: 'GET', headers, query } as unknown as NextApiRequest, status);
      expect(status.statusCode).toBe(200);
      expect(status.json).toHaveBeenCalledWith(expect.objectContaining({
        submitted: false, submissionStatus: 'unknown', expectedTxHash: hash,
      }));
      const duplicate = createMockResponse();
      await handler(post, duplicate);
      expect(duplicate.statusCode).toBe(409);
      expect(submitTxWithScriptRecoveryMock).toHaveBeenCalledTimes(1);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(dbTaskPayoutUpdateManyMock).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  it('refuses a status lookup for a transaction outside the authorized wallet', async () => {
    const address = 'addr_test_member';
    verifyJwtMock.mockReturnValue({ address });
    walletGetWalletMock.mockResolvedValue({ id: 'wallet', signersAddresses: [address] });
    dbTransactionFindUniqueMock.mockResolvedValue({ walletId: 'other' });
    const res = createMockResponse();
    await handler({
      method: 'GET', headers: { authorization: 'Bearer token' },
      query: { walletId: 'wallet', address, transactionId: 'tx' },
    } as unknown as NextApiRequest, res);
    expect(res.statusCode).toBe(403);
    expect(dbTransactionUpdateManyMock).not.toHaveBeenCalled();
    expect(submitTxWithScriptRecoveryMock).not.toHaveBeenCalled();
  });

  it('records a valid member witness without broadcasting when collateral signing is incomplete', async () => {
    const address = 'addr_test_member';
    const record = { id: 'tx-collateral', walletId: 'wallet', state: 0, signedAddresses: [] as string[], rejectedAddresses: [] as string[], txCbor: 'stored-tx-hex', txHash: null, txJson: '{}' };
    verifyJwtMock.mockReturnValue({ address });
    walletGetWalletMock.mockResolvedValue({ id: 'wallet', type: 'any', numRequiredSigners: 1, signersAddresses: [address] });
    readinessMock.mockResolvedValue({ ready: false });
    dbTransactionFindUniqueMock.mockResolvedValueOnce(record).mockResolvedValueOnce({ ...record, signedAddresses: [address], txCbor: 'updated-tx-hex' });
    dbTransactionUpdateManyMock.mockResolvedValue({ count: 1 });
    getProviderMock.mockReturnValue({ submitTx: jest.fn() });
    const res = createMockResponse();
    await handler({ method: 'POST', headers: { authorization: 'Bearer token' }, body: { walletId: 'wallet', transactionId: record.id, address, key: 'bb'.repeat(32), signature: 'aa'.repeat(64) } } as unknown as NextApiRequest, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(submitTxWithScriptRecoveryMock).not.toHaveBeenCalled();
    expect(dbTransactionUpdateManyMock).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: 0, txCbor: 'updated-tx-hex', signedAddresses: { set: [address] } }) }));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ submitted: false }));
  });

  it('updates transaction when payload is valid', async () => {
    const address = 'addr_test1qpl3w9v4l5qhxk778exampleaddress';
    const walletId = 'wallet-id-123';
    const transactionId = 'transaction-id-456';
    const signatureHex = 'aa'.repeat(64);
    const keyHex = 'bb'.repeat(64);

    verifyJwtMock.mockReturnValue({ address });

    walletGetWalletMock.mockResolvedValue({
      id: walletId,
      type: 'atLeast',
      numRequiredSigners: 1,
      signersAddresses: [address],
    });

    const transactionRecord = {
      id: transactionId,
      walletId,
      state: 0,
      signedAddresses: [] as string[],
      rejectedAddresses: [] as string[],
      txCbor: 'stored-tx-hex',
      txHash: null as string | null,
      txJson: '{}',
    };

    const updatedTransaction = {
      ...transactionRecord,
      signedAddresses: [address],
      txCbor: 'updated-tx-hex',
      state: 1,
      txHash: 'provided-hash',
      txJson: '{"multisig":{"state":1}}',
    };

    dbTransactionFindUniqueMock
      .mockResolvedValueOnce(transactionRecord)
      .mockResolvedValueOnce(updatedTransaction);

    dbTransactionUpdateManyMock.mockResolvedValue({ count: 1 });

    const submitTxMock = jest.fn<(txHex: string) => Promise<string>>();
    submitTxMock.mockResolvedValue('provided-hash');
    getProviderMock.mockReturnValue({ submitTx: submitTxMock });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId,
        transactionId,
        address,
        signature: signatureHex,
        key: keyHex,
        txHash: 'provided-hash',
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(addCorsCacheBustingHeadersMock).toHaveBeenCalledWith(res);
    expect(corsMock).toHaveBeenCalledWith(req, res);
    expect(verifyJwtMock).toHaveBeenCalledWith('valid-token');
    expect(createCallerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        db: dbMock,
        session: expect.objectContaining({
          user: { id: address },
          expires: expect.any(String),
        }),
      }),
    );
    expect(walletGetWalletMock).toHaveBeenCalledWith({ walletId, address });
    expect(dbTransactionFindUniqueMock).toHaveBeenNthCalledWith(1, {
      where: { id: transactionId },
    });
    expect(getProviderMock).toHaveBeenCalledWith(0);
    expect(submitTxMock).toHaveBeenCalledWith('updated-tx-hex');
    expect(dbTransactionUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: transactionId,
        signedAddresses: { equals: [] },
        rejectedAddresses: { equals: [] },
        txCbor: 'stored-tx-hex',
        txJson: '{}',
      },
      data: expect.objectContaining({
        signedAddresses: { set: [address] },
        rejectedAddresses: { set: [] },
        txCbor: 'updated-tx-hex',
        state: 1,
        txHash: 'provided-hash',
        txJson: expect.any(String),
      }),
    });
    expect(dbTransactionFindUniqueMock).toHaveBeenNthCalledWith(2, {
      where: { id: transactionId },
    });
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      transaction: updatedTransaction,
      submitted: true,
      txHash: 'provided-hash',
    });
  });

  it('records witness and returns 502 when signed transaction has PPView hash mismatch', async () => {
    const address = 'addr_test1qpl3w9v4l5qhxk778exampleaddress';
    const walletId = 'wallet-id-ppview';
    const transactionId = 'transaction-id-ppview';
    const signatureHex = 'aa'.repeat(64);
    const keyHex = 'bb'.repeat(64);
    const submissionError =
      'Transaction rejected: scriptIntegrityHash mismatch (PPViewHashesDontMatch). This transaction cannot be repaired';

    verifyJwtMock.mockReturnValue({ address });

    walletGetWalletMock.mockResolvedValue({
      id: walletId,
      type: 'atLeast',
      numRequiredSigners: 1,
      signersAddresses: [address],
    });

    const transactionRecord = {
      id: transactionId,
      walletId,
      state: 0,
      signedAddresses: [] as string[],
      rejectedAddresses: [] as string[],
      txCbor: 'stored-tx-hex',
      txHash: null as string | null,
      txJson: '{}',
    };

    const updatedTransaction = {
      ...transactionRecord,
      signedAddresses: [address],
      txCbor: 'updated-tx-hex',
      state: 0,
      txJson: JSON.stringify({
        multisig: {
          state: 0,
          submitted: false,
          submissionError,
        },
      }),
    };

    dbTransactionFindUniqueMock
      .mockResolvedValueOnce(transactionRecord)
      .mockResolvedValueOnce(updatedTransaction);

    dbTransactionUpdateManyMock.mockResolvedValue({ count: 1 });
    getProviderMock.mockReturnValue({ submitTx: jest.fn() });
    submitTxWithScriptRecoveryMock.mockRejectedValueOnce(new Error(submissionError));

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId,
        transactionId,
        address,
        signature: signatureHex,
        key: keyHex,
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(submitTxWithScriptRecoveryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        txHex: 'updated-tx-hex',
      }),
    );
    expect(dbTransactionUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          signedAddresses: { set: [address] },
          txCbor: 'updated-tx-hex',
          state: 0,
          txJson: expect.stringContaining('PPViewHashesDontMatch'),
        }),
      }),
    );
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Transaction witness recorded, but submission to network failed',
      transaction: updatedTransaction,
      submitted: false,
      txHash: undefined,
      submissionError,
    });
  });

  it('returns 403 when JWT address mismatches request address', async () => {
    verifyJwtMock.mockReturnValue({ address: 'addr_test1qpotheraddress' });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer mismatch-token' },
      body: {
        walletId: 'wallet-mismatch',
        transactionId: 'tx-mismatch',
        address: 'addr_test1qprequestaddress',
        signature: 'aa'.repeat(64),
        key: 'bb'.repeat(64),
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Address mismatch' });
    expect(createCallerMock).not.toHaveBeenCalled();
    expect(walletGetWalletMock).not.toHaveBeenCalled();
  });

  it('returns 404 when wallet is not found', async () => {
    const address = 'addr_test1qpwalletmissing';
    verifyJwtMock.mockReturnValue({ address });

    walletGetWalletMock.mockResolvedValue(null);

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId: 'wallet-missing',
        transactionId: 'tx-any',
        address,
        signature: 'aa'.repeat(64),
        key: 'bb'.repeat(64),
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(walletGetWalletMock).toHaveBeenCalledWith({
      walletId: 'wallet-missing',
      address,
    });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Wallet not found' });
    expect(dbTransactionFindUniqueMock).not.toHaveBeenCalled();
  });

  it('returns 404 when transaction is not found', async () => {
    const address = 'addr_test1qptransactionmissing';
    const walletId = 'wallet-without-transaction';
    const transactionId = 'missing-tx';
    verifyJwtMock.mockReturnValue({ address });

    walletGetWalletMock.mockResolvedValue({
      id: walletId,
      type: 'atLeast',
      numRequiredSigners: 1,
      signersAddresses: [address],
    });
    dbTransactionFindUniqueMock.mockResolvedValue(null);

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId,
        transactionId,
        address,
        signature: 'aa'.repeat(64),
        key: 'bb'.repeat(64),
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(dbTransactionFindUniqueMock).toHaveBeenCalledWith({
      where: { id: transactionId },
    });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Transaction not found' });
  });

  it('returns 401 when authorization header is missing', async () => {
    const req = {
      method: 'POST',
      headers: {},
      body: {},
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Unauthorized - Missing or malformed Authorization header (expected: Bearer <token>)' });
    expect(verifyJwtMock).not.toHaveBeenCalled();
    expect(createCallerMock).not.toHaveBeenCalled();
  });

  it('returns 409 when address already signed the transaction', async () => {
    const address = 'addr_test1qpmockalready';
    const walletId = 'wallet-id-dupe';
    const transactionId = 'transaction-id-dupe';
    const signatureHex = 'aa'.repeat(64);
    const keyHex = 'bb'.repeat(64);

    verifyJwtMock.mockReturnValue({ address });

    walletGetWalletMock.mockResolvedValue({
      id: walletId,
      type: 'atLeast',
      numRequiredSigners: 2,
      signersAddresses: [address, 'addr_test1qpother'],
    });

    dbTransactionFindUniqueMock.mockResolvedValue({
      id: transactionId,
      walletId,
      state: 0,
      signedAddresses: [address],
      rejectedAddresses: [],
      txCbor: 'stored-tx-hex',
      txHash: null,
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId,
        transactionId,
        address,
        signature: signatureHex,
        key: keyHex,
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(walletGetWalletMock).toHaveBeenCalledWith({ walletId, address });
    expect(dbTransactionFindUniqueMock).toHaveBeenCalledWith({ where: { id: transactionId } });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Address has already signed this transaction',
    });
    expect(dbTransactionUpdateManyMock).not.toHaveBeenCalled();
    expect(getProviderMock).not.toHaveBeenCalled();
  });

  it('returns 500 when stored transaction is missing txCbor', async () => {
    const address = 'addr_test1qpmissingtxcbor';
    const walletId = 'wallet-missing-txcbor';
    const transactionId = 'transaction-missing-txcbor';

    verifyJwtMock.mockReturnValue({ address });
    walletGetWalletMock.mockResolvedValue({
      id: walletId,
      type: 'atLeast',
      numRequiredSigners: 1,
      signersAddresses: [address],
    });
    dbTransactionFindUniqueMock.mockResolvedValue({
      id: transactionId,
      walletId,
      state: 0,
      signedAddresses: [] as string[],
      rejectedAddresses: [] as string[],
      txCbor: '',
      txHash: null as string | null,
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId,
        transactionId,
        address,
        signature: 'aa'.repeat(64),
        key: 'bb'.repeat(64),
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Stored transaction is missing txCbor',
    });
    expect(dbTransactionUpdateManyMock).not.toHaveBeenCalled();
  });

  it('persists repaired tx hex when script recovery succeeds', async () => {
    const address = 'addr_test1qprecoverysuccess';
    const walletId = 'wallet-id-recovery';
    const transactionId = 'transaction-id-recovery';
    const signatureHex = 'aa'.repeat(64);
    const keyHex = 'bb'.repeat(64);

    verifyJwtMock.mockReturnValue({ address });

    walletGetWalletMock.mockResolvedValue({
      id: walletId,
      type: 'atLeast',
      numRequiredSigners: 1,
      signersAddresses: [address],
      signersStakeKeys: ['stake_test1recovery'],
    });

    const transactionRecord = {
      id: transactionId,
      walletId,
      state: 0,
      signedAddresses: [] as string[],
      rejectedAddresses: [] as string[],
      txCbor: 'stored-tx-hex',
      txHash: null as string | null,
      txJson: '{}',
    };

    const updatedTransaction = {
      ...transactionRecord,
      signedAddresses: [address],
      txCbor: 'repaired-tx-hex',
      state: 1,
      txHash: 'recovered-hash',
      txJson: '{"multisig":{"state":1}}',
    };

    dbTransactionFindUniqueMock
      .mockResolvedValueOnce(transactionRecord)
      .mockResolvedValueOnce(updatedTransaction);

    dbTransactionUpdateManyMock.mockResolvedValue({ count: 1 });

    const submitTxMock = jest.fn<(txHex: string) => Promise<string>>();
    submitTxMock.mockResolvedValue('should-not-be-used-directly');
    getProviderMock.mockReturnValue({ submitTx: submitTxMock });

    submitTxWithScriptRecoveryMock.mockResolvedValueOnce({
      txHash: 'recovered-hash',
      txHex: 'repaired-tx-hex',
      repaired: true,
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token' },
      body: {
        walletId,
        transactionId,
        address,
        signature: signatureHex,
        key: keyHex,
      },
    } as unknown as NextApiRequest;

    const res = createMockResponse();

    await handler(req, res);

    expect(submitTxWithScriptRecoveryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        txHex: 'updated-tx-hex',
        appWallet: expect.objectContaining({ stakeScriptCbor: 'sdk-stake-script' }),
        submitter: expect.objectContaining({
          submitTx: expect.any(Function),
        }),
      }),
    );
    expect(dbTransactionUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: transactionId,
        signedAddresses: { equals: [] },
        rejectedAddresses: { equals: [] },
        txCbor: 'stored-tx-hex',
        txJson: '{}',
      },
      data: expect.objectContaining({
        signedAddresses: { set: [address] },
        rejectedAddresses: { set: [] },
        txCbor: 'repaired-tx-hex',
        state: 1,
        txHash: 'recovered-hash',
      }),
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      transaction: updatedTransaction,
      submitted: true,
      txHash: 'recovered-hash',
    });
  });

});

