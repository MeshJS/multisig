import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";
import { resolveNativeScriptHash, serializeNativeScript } from "@meshsdk/core";
import { transferMetadata } from "@/utils/walletAddressMode";

// POST /api/v1/wallet/transfer/import receives a wallet definition pushed from
// another instance. It takes no credentials by design (the receiving instance
// does not know the sender), so everything in the payload is a claim:
//  - signer entries must be what a real wallet's slot can hold (an address,
//    or the raw key hash Summon leaves for an unclaimed signer), not blanks
//    or junk,
//  - the payload's exporterAddress must never become the audit log's actor,
//  - the invite, its contacts and its ballots are written all-or-nothing.

const newWalletCreateMock: jest.Mock = jest.fn();
const contactCreateManyMock: jest.Mock = jest.fn();
const ballotCreateManyMock: jest.Mock = jest.fn();
const auditMock: jest.Mock = jest.fn(async () => undefined);
const transactionMock: jest.Mock = jest.fn();

const txClient = {
  newWallet: { create: newWalletCreateMock },
  contact: { createMany: contactCreateManyMock },
  ballot: { createMany: ballotCreateManyMock },
};

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: jest.fn(),
  cors: jest.fn(async () => undefined),
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: () => true,
  enforceBodySize: () => true,
}));

jest.mock("@/lib/security/rateLimit", () => ({
  __esModule: true,
  getClientIP: () => "203.0.113.7",
}));

jest.mock("@/lib/observability/audit", () => ({
  __esModule: true,
  audit: auditMock,
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {
    $transaction: transactionMock,
    // Writes outside the transaction would bypass the all-or-nothing
    // guarantee, so the top-level client deliberately has no model delegates.
  },
}));

const SIGNER_A =
  "addr_test1qz424242424242424242424242424242424242424242424mhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwasmdp8x6";
const SIGNER_STAKE =
  "stake_test1uzamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwc40u6yl";
// The same testnet base address as raw header + key hashes, the way some
// CIP-30 wallets return it.
const SIGNER_HEX = "00" + "aa".repeat(28) + "bb".repeat(28);
// Summon imports fill signers nobody has claimed with the bare key hash.
const SIGNER_KEY_HASH = "cc".repeat(28);
const CLAIMED_EXPORTER =
  "addr1qx424242424242424242424242424242424242424242424mhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwascmu829";

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>;

const payload = (overrides: Record<string, unknown> = {}, walletOverrides: Record<string, unknown> = {}) => ({
  format: "multisig-wallet-transfer",
  version: 1,
  exportedAt: "2026-12-01T00:00:00.000Z",
  exportedFromOrigin: "https://other.example",
  exporterAddress: CLAIMED_EXPORTER,
  wallet: {
    name: "Treasury",
    description: "",
    type: "atLeast",
    signersAddresses: [SIGNER_A, SIGNER_STAKE],
    signersStakeKeys: [],
    signersDRepKeys: [],
    signersDescriptions: ["Alice", "Bob"],
    numRequiredSigners: 2,
    scriptCbor: "8201828200581c00",
    stakeCredentialHash: null,
    profileImageIpfsUrl: null,
    ...walletOverrides,
  },
  ...overrides,
});

const postRequest = (body: unknown): NextApiRequest =>
  ({ method: "POST", body, query: {}, headers: { host: "multisig.test" } } as unknown as NextApiRequest);

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/wallet/transfer/import"));
});

beforeEach(() => {
  jest.clearAllMocks();
  (transactionMock as any).mockImplementation(async (fn: (tx: typeof txClient) => unknown) => fn(txClient));
  (newWalletCreateMock as any).mockResolvedValue({ id: "new-wallet-1" });
  (contactCreateManyMock as any).mockResolvedValue({ count: 1 });
  (ballotCreateManyMock as any).mockResolvedValue({ count: 1 });
});

describe("POST /api/v1/wallet/transfer/import — signer validation", () => {
  it("round-trips the Summon address and scripts and rejects a substituted address", async () => {
    const payment = { type: "sig" as const, keyHash: "aa".repeat(28) };
    const stake = { type: "sig" as const, keyHash: "bb".repeat(28) };
    const {address, scriptCbor} = serializeNativeScript(payment, resolveNativeScriptHash(stake), 0, true);
    const multisig = {address, payment_script: scriptCbor!, stake_script: serializeNativeScript(stake,undefined,0).scriptCbor!};
    const metadata = transferMetadata({rawImportBodies:{multisig},signersStakeKeys:[]});
    const res = createMockResponse();
    await handler(postRequest(payload({}, {scriptCbor, ...metadata})),res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(newWalletCreateMock).toHaveBeenCalledWith({data:expect.objectContaining({
      paymentCbor:scriptCbor,rawImportBodies:expect.objectContaining({multisig}),
    })});
    const bad = createMockResponse();
    await handler(postRequest(payload({}, {scriptCbor,multisig:{...multisig,address:SIGNER_A}})),bad);
    expect(bad.status).toHaveBeenCalledWith(400);
    expect(newWalletCreateMock).toHaveBeenCalledTimes(1);
  });

  it("accepts payment and stake addresses as signers", async () => {
    const res = createMockResponse();
    await handler(postRequest(payload()), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      newWalletId: "new-wallet-1",
      inviteUrl: "https://multisig.test/wallets/invite/new-wallet-1",
    });
  });

  it.each([
    ["a mainnet payment address", CLAIMED_EXPORTER],
    ["a hex CIP-30 address", SIGNER_HEX],
    ["an unclaimed slot's raw key hash", SIGNER_KEY_HASH],
    ["an upper-case raw key hash", SIGNER_KEY_HASH.toUpperCase()],
  ])("accepts %s, the way an export of a real wallet carries it", async (_label, signer) => {
    const res = createMockResponse();
    await handler(postRequest(payload({}, { signersAddresses: [SIGNER_A, signer] })), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(newWalletCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ signersAddresses: [SIGNER_A, signer] }),
    });
  });

  it.each([
    ["a non-string entry (it used to become a blank signer)", [SIGNER_A, null]],
    ["a number", [42]],
    ["an empty string", [SIGNER_A, ""]],
    ["text that is not an address", ["alice"]],
    ["an upper-cased (non-canonical) address", [SIGNER_A.toUpperCase()]],
    ["a key hash one byte short", ["cc".repeat(27)]],
    ["hex that is not an address", ["ff".repeat(57)]],
  ])("rejects %s with 400 and writes nothing", async (_label, signers) => {
    const res = createMockResponse();
    await handler(postRequest(payload({}, { signersAddresses: signers })), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: expect.stringMatching(/^wallet\.signersAddresses\[\d+\] is not a Cardano address or key hash$/),
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("names the index of the first bad signer", async () => {
    const res = createMockResponse();
    await handler(postRequest(payload({}, { signersAddresses: [SIGNER_A, SIGNER_STAKE, "nope"] })), res);

    expect(res.json).toHaveBeenCalledWith({
      error: "wallet.signersAddresses[2] is not a Cardano address or key hash",
    });
  });
});

describe("POST /api/v1/wallet/transfer/import — audit attribution", () => {
  it("records the payload's exporter as a claim, not as the actor", async () => {
    const res = createMockResponse();
    await handler(postRequest(payload()), res);

    expect(auditMock).toHaveBeenCalledTimes(1);
    const event = (auditMock.mock.calls[0] as unknown[])[1] as Record<string, any>;
    expect(event.actorAddress).toBeNull();
    expect(event.action).toBe("wallet.transfer.import");
    expect(event.resourceId).toBe("new-wallet-1");
    expect(event.metadata.claimedExporterAddress).toBe(CLAIMED_EXPORTER);
  });

  it("still records a null claim when the payload names no exporter", async () => {
    const res = createMockResponse();
    await handler(postRequest(payload({ exporterAddress: undefined })), res);

    const event = (auditMock.mock.calls[0] as unknown[])[1] as Record<string, any>;
    expect(event.actorAddress).toBeNull();
    expect(event.metadata.claimedExporterAddress).toBeNull();
  });
});

describe("POST /api/v1/wallet/transfer/import — atomic writes", () => {
  const withExtras = () =>
    payload({
      contacts: [{ name: "Exchange", address: SIGNER_A }],
      ballots: [{ items: ["gov_action1xyz"], choices: ["Yes"], type: 0 }],
    });

  it("writes the invite, contacts and ballots inside one transaction", async () => {
    const res = createMockResponse();
    await handler(postRequest(withExtras()), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(newWalletCreateMock).toHaveBeenCalledTimes(1);
    expect(contactCreateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ walletId: "new-wallet-1", address: SIGNER_A })],
      }),
    );
    expect(ballotCreateManyMock).toHaveBeenCalledWith({
      data: [expect.objectContaining({ walletId: "new-wallet-1", items: ["gov_action1xyz"] })],
    });
  });

  it("answers 500 without leaking the error, and audits nothing, when a later write fails", async () => {
    (ballotCreateManyMock as any).mockRejectedValue(new Error("connection reset by peer"));
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const res = createMockResponse();
    await handler(postRequest(withExtras()), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Failed to import wallet" });
    // The rejection propagates out of the $transaction callback, which is what
    // makes Prisma roll the invite and its contacts back.
    await expect((transactionMock.mock.results[0] as { value: Promise<unknown> }).value).rejects.toThrow(
      "connection reset by peer",
    );
    expect(auditMock).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
