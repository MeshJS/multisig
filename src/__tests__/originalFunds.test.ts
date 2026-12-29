import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { MeshTxBuilder, type UTxO } from "@meshsdk/core";
import { csl } from "@meshsdk/core-csl";
import { Address, HexBlob } from "@meshsdk/core-cst";
import type { Wallet } from "@prisma/client";
import type { AuthCtx } from "@/server/api/trpc";
import { buildMultisigWallet, buildWallet } from "@/utils/common";
import { normalizeStakeAddress } from "@/utils/addressCompatibility";
import { portableMetadata } from "@/utils/walletAddressMode";
import {
  signerEdit,
  upgradeDecision,
  approveStakingUpgrade,
} from "@/lib/server/stakingUpgrade";
import { assetsFromValue } from "@/lib/tx-risk/transaction";
import { paymentCredential } from "@/lib/tx-risk/classify";
import { getKoiosReader } from "@/lib/server/koios/reader";
import {
  originalFunds,
  originalRoute,
  proposeOriginalTransfer,
} from "@/lib/server/originalFunds";

jest.mock("@/lib/server/koios/reader", () => ({ getKoiosReader: jest.fn() }));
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
jest.mock("@/lib/notifications/center", () => ({
  enqueueSignatureRequiredNotifications: jest.fn(),
}));
jest.mock("@/lib/observability/audit", () => ({ audit: jest.fn() }));

const signer =
  "addr_test1vz46h2at4w46h2at4w46h2at4w46h2at4w46h2at4w46h2cw5nyuy";
const row = {
  id: "wallet",
  name: "Treasury",
  description: null,
  type: "atLeast",
  numRequiredSigners: 1,
  signersAddresses: [signer],
  signersStakeKeys: [normalizeStakeAddress("e0" + "cd".repeat(28))],
  signersDRepKeys: [] as string[],
  signersDescriptions: ["Alice"],
  stakeCredentialHash: null,
  rawImportBodies: null,
  scriptCbor: "",
  verified: [] as string[],
  ownerAddress: signer,
  isArchived: false,
  clarityApiKey: null,
  migrationTargetWalletId: null,
  profileImageIpfsUrl: null,
  vaultSalt: null,
} satisfies Wallet;
row.scriptCbor = buildMultisigWallet(row, 0)!.getPaymentScript()!;
const request = { walletId: row.id, network: 0 as const };
const source = buildWallet({ ...row, signersStakeKeys: [] }, 0).address;
const destination = buildWallet(row, 0).address;
const nft = "bc".repeat(28) + "0102";
const input = (index: number, coin = "5000000"): UTxO => ({
  input: { txHash: "01".repeat(32), outputIndex: index },
  output: {
    address: source,
    amount: [
      { unit: "lovelace", quantity: coin },
      ...(index === 0 ? [{ unit: nft, quantity: "1" }] : []),
    ],
  },
});

function setup(wallet: Wallet = row) {
  const read = jest
    .fn<(address: string) => Promise<UTxO[]>>()
    .mockResolvedValue([input(0), input(1)]);
  jest.mocked(getKoiosReader).mockReturnValue({
    network: 0,
    cacheNamespace: "koios-v1",
    fetchAddressUTxOs: read,
    fetchUTxOs: async () => [],
  });
  const other = jest.fn<() => Promise<Wallet[]>>().mockResolvedValue([]);
  const pending = jest
    .fn<() => Promise<{ id: string; state: number; txCbor: string }[]>>()
    .mockResolvedValue([]);
  const insert = jest
    .fn<({ data }: { data: { txCbor: string } }) => Promise<unknown>>()
    .mockImplementation(async ({ data }) => ({ id: "tx", ...data }));
  const db = {
    wallet: {
      findUnique: async () => wallet,
      findMany: other,
      update: jest.fn(),
    },
    transaction: {
      findMany: pending,
      create: insert,
      findFirst: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
    },
    proxy: { findMany: async () => [] },
    $queryRaw: jest.fn(),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  const ctx = {
    db,
    sessionAddress: signer,
    sessionWallets: [signer],
  } as unknown as AuthCtx;
  const check = (review = false) => originalFunds(ctx, { ...request, review });
  const propose = (hash: string) =>
    proposeOriginalTransfer(ctx, { ...request, hash });
  return { read, other, pending, insert, db, ctx, check, propose };
}

describe("opt-in staking", () => {
  const legacy = { ...row, signersStakeKeys: ["e0" + "cd".repeat(28)] };
  const change = {
    walletId: row.id,
    activeAddress: signer,
    source,
    destination,
    approve: true,
  };
  it("preserves the payment address across signer edits and legacy imports", () => {
    const empty = { ...row, signersStakeKeys: [] };
    const edited = {
      ...empty,
      ...signerEdit(empty, row.signersStakeKeys, [signer]),
    } as Wallet;
    expect(originalRoute(edited, 0)).toBeNull();
    expect(upgradeDecision(edited, change).upgraded).toBe(true);
    expect(signerEdit(legacy, row.signersStakeKeys, [signer])).toEqual({});
    expect(() => signerEdit(empty, row.signersStakeKeys, ["other"])).toThrow(
      /own missing/,
    );
    expect(portableMetadata(legacy)).toEqual({ paymentOnly: true });
    expect(() => signerEdit(row, [], [signer])).toThrow(/change/);
    expect(() => upgradeDecision(empty, change)).toThrow(/changed/);
  });

  it("requires current endpoints and a signer, and never creates a transaction on approval", async () => {
    expect(() =>
      upgradeDecision(legacy, { ...change, destination: source }),
    ).toThrow(/changed/);
    expect(() =>
      upgradeDecision(legacy, { ...change, activeAddress: "unknown" }),
    ).toThrow(/signer/);
    const { ctx, db, insert, read } = setup(legacy);
    db.transaction.findFirst.mockResolvedValueOnce({ id: "pending" });
    await expect(approveStakingUpgrade(ctx, change)).rejects.toThrow(/pending/);
    expect(db.wallet.update).not.toHaveBeenCalled();
    await expect(approveStakingUpgrade(ctx, change)).resolves.toMatchObject({
      upgraded: true,
    });
    expect(db.wallet.update).toHaveBeenCalledTimes(1);
    expect(insert).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("counts distinct signers, supports withdrawal, and retains unrelated metadata after the switch", () => {
    const second = Address.fromBytes(
      HexBlob("60" + "11".repeat(28)),
    ).toBech32();
    const multi = {
      ...legacy,
      signersAddresses: [signer, second],
      signersStakeKeys: [...legacy.signersStakeKeys, "e0" + "22".repeat(28)],
      numRequiredSigners: 2,
      rawImportBodies: { lockedSigners: true },
    };
    multi.scriptCbor = buildMultisigWallet(multi, 0)!.getPaymentScript()!;
    const current = buildWallet(multi, 0);
    expect(buildMultisigWallet(multi, 0)!.getScript().address).toBe(
      current.address,
    );
    const review = {
      ...change,
      source: current.address,
      destination: current.capabilities!.stakingUpgradeAddress!,
    };
    const first = upgradeDecision(multi, review);
    expect(first).toMatchObject({ upgraded: false, count: 1, required: 2 });
    const saved = { ...multi, ...first.data } as Wallet;
    expect(saved.signersStakeKeys).toEqual(multi.signersStakeKeys);
    expect(originalRoute(saved, 0)?.destination).toBe(review.source);
    expect(originalRoute(saved, 0)?.source).not.toBe(review.destination);
    expect(portableMetadata(saved)).toEqual({
      lockedSigners: true,
      paymentOnly: true,
    });
    expect(upgradeDecision(saved, review).count).toBe(1);
    expect(upgradeDecision(saved, { ...review, approve: false }).count).toBe(0);
    const final = upgradeDecision(saved, { ...review, activeAddress: second });
    expect(final.upgraded).toBe(true);
    expect(final.data.rawImportBodies).toEqual({
      lockedSigners: true,
      upgradedFromPayment: true,
    });
    const upgraded = { ...saved, ...final.data } as Wallet;
    expect(originalRoute(upgraded, 0)).toMatchObject({
      source: review.source,
      destination: review.destination,
    });
    expect(() => upgradeDecision(upgraded, review)).toThrow(/changed/);
  });
});

describe("original address transfers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("keeps the staking destination and only looks up the original address", async () => {
    const { read, check } = setup();
    expect(source).not.toBe(destination);
    expect(await check()).toMatchObject({ source, destination, review: null });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(source);
    read.mockResolvedValueOnce([]);
    expect(await check()).toBeNull();
    expect((await check())?.source).toBe(source);
  });

  it("excludes payment-only wallets and rejects a mismatched stored script or network", () => {
    expect(originalRoute({ ...row, signersStakeKeys: [] }, 0)).toBeNull();
    expect(() => originalRoute({ ...row, scriptCbor: "00" }, 0)).toThrow(
      /verified/,
    );
    expect(() => originalRoute(row, 1)).toThrow(/verified/);
  });

  it("ignores reordered inputs but resurfaces a deposit replacing the same balance", async () => {
    const { check, read } = setup();
    const first = await check();
    expect(first?.noticeVersion).toMatch(/^[a-f0-9]{64}$/);
    read.mockResolvedValueOnce([input(1), input(0)]);
    expect((await check())?.noticeVersion).toBe(first?.noticeVersion);
    read.mockResolvedValueOnce([input(0), input(2)]);
    const replacement = await check();
    expect(replacement?.assets).toEqual(first?.assets);
    expect(replacement?.noticeVersion).not.toBe(first?.noticeVersion);
  });

  it("requires a signer session before looking up funds", async () => {
    const { ctx, read, check } = setup();
    ctx.sessionWallets = ["other"];
    await expect(check()).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it("creates an unsigned, fee-balanced proposal with every input and NFT", async () => {
    const { insert, db, check, propose } = setup();
    const preview = (await check(true))!.review!;
    expect(insert).not.toHaveBeenCalled();
    await expect(propose(preview.hash)).resolves.toEqual({
      transactionId: "tx",
    });
    expect(db.$queryRaw).toHaveBeenCalled();
    expect(insert).toHaveBeenCalledWith({
      data: expect.objectContaining({
        state: 0,
        signedAddresses: [],
        walletId: row.id,
      }),
    });
    const tx = csl.Transaction.from_hex(insert.mock.calls[0]![0].data.txCbor);
    expect(tx.witness_set().vkeys()?.len() ?? 0).toBe(0);
    expect(tx.witness_set().native_scripts()!.get(0).hash().to_hex()).toEqual(
      paymentCredential(source).paymentHash,
    );
    expect(tx.body().inputs().len()).toBe(2);
    const out = tx.body().outputs().get(0);
    expect(out.address().to_bech32()).toBe(destination);
    expect(assetsFromValue(out.amount())).toContainEqual({
      unit: nft,
      quantity: "1",
    });
    expect(BigInt(preview.fee) + BigInt(out.amount().coin().to_str())).toBe(
      10000000n,
    );
  });

  it("does not offer a transfer if another registration shares the script", async () => {
    const { other, check, propose, insert } = setup();
    other.mockResolvedValue([{ ...row, id: "legacy", signersStakeKeys: [] }]);
    expect(await check(true)).toMatchObject({
      blocked: "shared",
      review: null,
    });
    await expect(propose("00".repeat(32))).rejects.toThrow();
    expect(insert).not.toHaveBeenCalled();
  });

  it("uses the original witness when SDK key ordering differs for two signers", async () => {
    const second = Address.fromBytes(
      HexBlob("60" + "11".repeat(28)),
    ).toBech32();
    const multi = {
      ...row,
      signersAddresses: [signer, second],
      numRequiredSigners: 2,
      signersStakeKeys: [
        ...row.signersStakeKeys,
        normalizeStakeAddress("e0" + "22".repeat(28)),
      ],
    };
    multi.scriptCbor = buildMultisigWallet(multi, 0)!.getPaymentScript()!;
    const route = originalRoute(multi, 0)!;
    const otherAddress = buildWallet(multi, 0).capabilities!
      .alternateAddresses![1]!;
    const otherRoute = originalRoute(multi, 0, otherAddress)!;
    expect(otherRoute.destination).toBe(route.destination);
    expect(otherRoute.scriptCbor).toBe(multi.scriptCbor);
    expect(originalRoute(multi, 0, signer)).toBeNull();
    expect(originalRoute(multi, 0, route.destination)).toBeNull();
    const otherFunds = setup(multi);
    const alternateInput = input(0);
    alternateInput.output.address = otherAddress;
    otherFunds.read.mockResolvedValue([alternateInput]);
    const alternateReview = await originalFunds(otherFunds.ctx, {
      ...request,
      source: otherAddress,
      review: true,
    });
    await proposeOriginalTransfer(otherFunds.ctx, {
      ...request,
      source: otherAddress,
      hash: alternateReview!.review!.hash,
    });
    const alternateTx = csl.Transaction.from_hex(
      otherFunds.insert.mock.calls[0]![0].data.txCbor,
    );
    expect(
      alternateTx.witness_set().native_scripts()!.get(0).hash().to_hex(),
    ).toBe(paymentCredential(otherAddress).paymentHash);
    expect(alternateTx.body().outputs().get(0).address().to_bech32()).toBe(
      route.destination,
    );
    const old = paymentCredential(route.source).paymentHash;
    expect(old).not.toBe(paymentCredential(route.destination).paymentHash);
    const { check, propose, read, insert } = setup(multi);
    const funds = input(0);
    funds.output.address = route.source;
    read.mockResolvedValue([funds]);
    const review = (await check(true))!.review!;
    await propose(review.hash);
    const tx = csl.Transaction.from_hex(insert.mock.calls[0]![0].data.txCbor);
    expect(tx.witness_set().native_scripts()!.get(0).hash().to_hex()).toBe(old);
    expect(tx.body().outputs().get(0).address().to_bech32()).toBe(
      route.destination,
    );
  });

  it("requires fresh review if deposits change", async () => {
    const { read, check, propose, insert } = setup();
    const preview = (await check(true))!.review!;
    read.mockResolvedValue([input(0), input(1), input(2)]);
    await expect(propose(preview.hash)).rejects.toThrow(/changed/);
    expect(insert).not.toHaveBeenCalled();
  });

  it("blocks pending inputs and rechecks inside the insertion transaction", async () => {
    const { pending, check, propose, insert } = setup();
    const preview = (await check(true))!.review!;
    await propose(preview.hash);
    const txCbor = insert.mock.calls[0]![0].data.txCbor;
    pending
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: "existing", state: 0, txCbor }]);
    await expect(propose(preview.hash)).rejects.toThrow(/another proposal/);
    expect(await check(true)).toMatchObject({
      blocked: "pending",
      pendingId: "existing",
      review: null,
    });
    pending.mockResolvedValueOnce([{ id: "submitted", state: 1, txCbor }]);
    expect(await check(true)).toMatchObject({
      blocked: "pending",
      pendingId: null,
      review: null,
    });
  });

  it("handles native assets with no separate fee input and refuses insufficient ADA", async () => {
    const { read, check, insert } = setup();
    read.mockResolvedValueOnce([input(0)]);
    expect((await check(true))?.review?.fee).toBeDefined();
    read.mockResolvedValueOnce([input(0, "920000")]);
    await expect(check(true)).rejects.toThrow(/minimum ADA/);
    expect(insert).not.toHaveBeenCalled();
  });
});
