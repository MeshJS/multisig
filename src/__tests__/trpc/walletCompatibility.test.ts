import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import jwt from "jsonwebtoken";
import {
  MeshTxBuilder,
  resolveNativeScriptHash,
  serializeNativeScript,
  type NativeScript,
  type UTxO,
} from "@meshsdk/core";
import { resolveTxHash } from "@meshsdk/core-cst";
import { bech32 } from "@scure/base";
import type { createCaller as createAppCaller } from "@/server/api/root";
import type { db as database } from "@/server/db";
import { csl } from "@meshsdk/core-csl";
import { getKoiosReader } from "@/lib/server/koios/reader";
import { resolveServerWallet } from "@/lib/server/walletScriptAddress";
import type { DbWalletWithLegacy } from "@/types/wallet";
import { buildTwoOfThreeScript } from "../../../e2e/helpers/apiHelpers";
import { nativeScriptScenario } from "../../../scripts/ci-smoke/scenarios/native-script";
import { createMockResponse, makeApiRequest } from "../apiTestUtils";
import { cleanupFixtures } from "./fixtures";
import { makeWalletCtx } from "./helpers";

jest.mock("superjson", () => ({
  __esModule: true,
  default: { serialize: (v: unknown) => v, deserialize: (v: unknown) => v },
}));
jest.mock("@/server/auth", () => ({ getServerAuthSession: jest.fn() }));
jest.mock("@/lib/cors", () => ({
  cors: jest.fn(),
  addCorsCacheBustingHeaders: jest.fn(),
}));
jest.mock("@/lib/observability/audit", () => ({ audit: jest.fn() }));
jest.mock("@/lib/server/koios/reader", () => ({ getKoiosReader: jest.fn() }));
jest.mock("@/lib/server/koios/submission", () => ({
  getKoiosSubmitter: () => {
    throw new Error("A proposal must never broadcast");
  },
}));
jest.mock("@/utils/get-tx-builder", () => ({
  getTxBuilder: async () =>
    Object.assign(new MeshTxBuilder().setNetwork("preprod"), {
      chainReader: {
        fetchProtocolParameters: async () => ({
          maxTxSize: 16384,
          coinsPerUtxoSize: 4310,
        }),
      },
    }),
}));

let createCaller: typeof createAppCaller;
let db: typeof database;
const wallets: string[] = [];
function testAddress(hex: string) {
  const prefix = hex.startsWith("e0") ? "stake_test" : "addr_test";
  return bech32.encode(prefix, bech32.toWords(Buffer.from(hex, "hex")), false);
}
const hashes = ["dd", "11", "77"].map((h) => h.repeat(28));
const signers = hashes.map((h) => testAddress("60" + h));
const alice = signers[0]!;
const bob = signers[1]!;
const stakeKeys = ["33", "aa", "22"].map((h) => "e0" + h.repeat(28));
const rewards = stakeKeys.map(testAddress);
const script = (keys: string[]): NativeScript => ({
  type: "atLeast",
  required: 2,
  scripts: keys.map((keyHash) => ({ type: "sig", keyHash })),
});
const original = serializeNativeScript(script(hashes), undefined, 0);
const sorted = serializeNativeScript(script([...hashes].sort()), undefined, 0);
const payload = {
  schemaVersion: 1 as const,
  id: "old-wallet",
  name: "Treasury",
  description: "",
  type: "atLeast" as const,
  signersAddresses: signers,
  signersDescriptions: ["Alice", "Bob", "Carol"],
  signersStakeKeys: [] as string[],
  signersDRepKeys: [] as string[],
  numRequiredSigners: 2,
  stakeCredentialHash: null,
  // Older releases could persist sorted CBOR but show the signer-order deposit address.
  scriptCbor: sorted.scriptCbor!,
  rawImportBodies: null,
};

function caller(address: string) {
  return createCaller({ ...makeWalletCtx(address), db });
}

async function importHistorical(
  overrides: {
    rawImportBodies?: object;
    signersStakeKeys?: string[];
    scriptCbor?: string;
  } = {},
) {
  const wallet = await caller(alice).wallet.importWallet({
    source: "instance",
    originUrl: "https://example.org",
    originalWalletId: payload.id,
    verifiedSigner: alice,
    payload: { ...payload, ...overrides },
  });
  wallets.push(wallet.id);
  return wallet.id;
}

async function read(walletId: string) {
  const row = await caller(alice).wallet.getWallet({
    walletId,
    address: alice,
  });
  return resolveServerWallet(row as DbWalletWithLegacy, alice);
}

async function upgradeFixture() {
  const walletId = await importHistorical({ signersStakeKeys: stakeKeys });
  const current = await read(walletId);
  expect(current.address).toBe(original.address);
  const destination = current.capabilities?.stakingUpgradeAddress;
  if (!destination) throw new Error("Expected an opt-in staking address");
  return { walletId, source: current.address, destination, approve: true };
}

const describeWithDb = process.env.DATABASE_URL ? describe : describe.skip;
describeWithDb("wallet address compatibility (Postgres)", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
  });

  afterEach(async () => {
    for (const walletId of wallets.splice(0))
      await cleanupFixtures(db, { walletId });
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it.each([false, true])(
    "matches Playwright for new wallets with stake keys = %s",
    async (withStake) => {
      const signersStakeKeys = withStake ? rewards : [];
      const fixture = await buildTwoOfThreeScript(
        signers,
        withStake ? rewards : null,
      );
      const wallet = await caller(alice).wallet.createWallet({
        ...payload,
        stakeCredentialHash: undefined,
        signersStakeKeys,
        scriptCbor: original.scriptCbor!,
      });
      wallets.push(wallet.id);
      expect(wallet.signersAddresses).toEqual(signers);
      expect(wallet.scriptCbor).toBe(sorted.scriptCbor);
      expect(wallet.rawImportBodies).toMatchObject({
        paymentScriptMode: "sorted",
      });
      expect(await read(wallet.id)).toMatchObject(fixture);
    },
  );

  it("retains a legacy deposit address even when the stored script was sorted", async () => {
    expect(original.address).not.toBe(sorted.address);
    const walletId = await importHistorical();
    expect(await read(walletId)).toMatchObject({
      address: original.address,
      scriptCbor: original.scriptCbor,
    });
  });

  it("checks the smoke client's query and decoded payment script against the v1 handler", async () => {
    const { default: handler } = await import("@/pages/api/v1/nativeScript");
    const wallet = { id: await importHistorical(), address: original.address };
    const botId = "smoke-bot";
    const botToken = jwt.sign(
      { address: alice, botId, type: "bot" },
      process.env.JWT_SECRET!,
      { expiresIn: "1m" },
    );
    const transport = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, options) => {
        const request = new URL(url instanceof Request ? url.url : url);
        const res = createMockResponse();
        await handler(
          makeApiRequest({
            method: "GET",
            query: Object.fromEntries(request.searchParams),
            headers: Object.fromEntries(new Headers(options?.headers)),
          }),
          res,
        );
        return Response.json(jest.mocked(res.json).mock.calls[0]?.[0], {
          status: res.statusCode,
        });
      });
    try {
      const result = await nativeScriptScenario({
        version: "1",
        baseUrl: "https://example.org",
        botAddress: alice,
        botToken,
        botId,
        signerAddresses: signers,
        wallets: { legacy: wallet, hierarchical: wallet, sdk: wallet },
      });
      expect(result).toMatchObject({ passed: true });
    } finally {
      transport.mockRestore();
    }
  });

  it("imports and re-exports Summon payment and stake scripts without flattening them", async () => {
    const payment: NativeScript = { type: "all", scripts: [script(hashes)] };
    const stake = script([...hashes].reverse());
    const base = serializeNativeScript(
      payment,
      resolveNativeScriptHash(stake),
      0,
      true,
    );
    const multisig = {
      address: base.address,
      payment_script: base.scriptCbor!,
      stake_script: serializeNativeScript(stake, undefined, 0).scriptCbor!,
    };
    const walletId = await importHistorical({
      rawImportBodies: { multisig },
      scriptCbor: multisig.payment_script,
    });
    const wallet = await read(walletId);
    expect(wallet).toMatchObject({
      address: base.address,
      scriptCbor: multisig.payment_script,
      stakeScriptCbor: multisig.stake_script,
    });
    expect(wallet.capabilities?.stakingUpgradeAddress).toBeUndefined();
    const exported = await caller(alice).wallet.exportTransferPayload({
      walletId,
    });
    expect(exported.wallet.multisig).toEqual(multisig);
  });

  it("serializes signer approvals and blocks the switch while a transaction is pending", async () => {
    const change = await upgradeFixture();
    const { walletId } = change;
    const first = { ...change, activeAddress: alice };
    await expect(
      caller(bob).wallet.approveStakingUpgrade(first),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const votes = await Promise.all(
      [1, 2].map(() => caller(alice).wallet.approveStakingUpgrade(first)),
    );
    expect(votes.map((v) => v.count)).toEqual([1, 1]);
    expect((await read(walletId)).address).toBe(change.source);
    const pending = await db.transaction.create({
      data: {
        walletId,
        txJson: "{}",
        txCbor: "00",
        state: 0,
        signedAddresses: [],
        rejectedAddresses: [],
      },
    });
    await expect(
      caller(bob).wallet.approveStakingUpgrade({
        ...change,
        activeAddress: bob,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await read(walletId)).address).toBe(change.source);
    await db.transaction.delete({ where: { id: pending.id } });
    await expect(
      caller(alice).wallet.approveStakingUpgrade({ ...first, approve: false }),
    ).resolves.toMatchObject({ count: 0, upgraded: false });
  });

  it("switches at quorum, reviews the original balance and saves only one unsigned transfer", async () => {
    const change = await upgradeFixture();
    const { walletId, source, destination } = change;
    const votes = await Promise.all(
      [alice, bob].map((activeAddress) =>
        caller(activeAddress).wallet.approveStakingUpgrade({
          ...change,
          activeAddress,
        }),
      ),
    );
    expect(votes.map((v) => v.count).sort()).toEqual([1, 2]);
    expect((await read(walletId)).address).toBe(destination);
    expect(await db.transaction.count({ where: { walletId } })).toBe(0);

    const amount = [
      { unit: "lovelace", quantity: "8000000" },
      { unit: "bc".repeat(28) + "01", quantity: "1" },
    ];
    const fetchAddressUTxOs = jest
      .fn<(address: string) => Promise<UTxO[]>>()
      .mockResolvedValue([
        {
          input: { txHash: "01".repeat(32), outputIndex: 0 },
          output: { address: source, amount },
        },
      ]);
    jest.mocked(getKoiosReader).mockReturnValue({
      network: 0,
      cacheNamespace: "koios-v1",
      fetchAddressUTxOs,
      fetchUTxOs: async () => [],
    });
    const request = { walletId, source, network: 0 as const };
    const api = caller(alice).transaction;
    const outsider = testAddress("60" + "ff".repeat(28));
    await expect(
      caller(outsider).transaction.originalFunds({ ...request, review: true }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fetchAddressUTxOs).not.toHaveBeenCalled();
    const review = await api.originalFunds({ ...request, review: true });
    expect(fetchAddressUTxOs).toHaveBeenCalledWith(source);
    expect(review).toMatchObject({
      source,
      destination,
      blocked: null,
      assets: expect.arrayContaining(amount),
    });
    if (!review?.review) throw new Error("Missing transfer review");
    const hash = review.review.hash;
    await expect(
      api.proposeOriginalTransfer({ ...request, hash: "00".repeat(32) }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const results = await Promise.allSettled(
      [alice, bob].map((address) =>
        caller(address).transaction.proposeOriginalTransfer({
          ...request,
          hash,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toMatchObject([
      { reason: { code: "CONFLICT" } },
    ]);
    const rows = await db.transaction.findMany({ where: { walletId } });
    expect(rows).toMatchObject([{ state: 0, signedAddresses: [] }]);
    const tx = rows[0]!;
    expect(resolveTxHash(tx.txCbor)).toBe(hash);
    const decoded = csl.Transaction.from_hex(tx.txCbor);
    expect(decoded.body().outputs().get(0).address().to_bech32()).toBe(
      destination,
    );
    expect(decoded.witness_set().native_scripts()?.get(0).to_hex()).toBe(
      original.scriptCbor,
    );
    await expect(
      api.originalFunds({ ...request, review: true }),
    ).resolves.toMatchObject({
      blocked: "pending",
      review: null,
    });
  });
});
