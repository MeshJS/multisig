import { beforeEach, afterEach, expect, it, jest } from "@jest/globals";
import { bech32 } from "@scure/base";
import { csl } from "@meshsdk/core-csl";
import { resolveTxHash } from "@meshsdk/core-cst";
import { getProvider } from "@/utils/get-provider";
import {
  getLabel1854Registrations,
  resetLabel1854Cache,
} from "@/lib/server/label1854Index";
import { assetHistory } from "@/lib/server/koios/wallet";
import { confirmedPreprodTransaction } from "@/lib/server/koios/history";
import { collectWalletBalanceSummary } from "../../scripts/ci/framework/walletBalances";
import type { CIBootstrapContext } from "../../scripts/ci/framework/types";
import { resolveTransactionRisks } from "@/lib/tx-risk/transaction";
import { onChainTxToTokenFlow } from "@/utils/token-flow/from-onchain";
import { fetchVoteDelegation } from "@/lib/staking/vote-delegation";
import { utxosFetcher } from "@/lib/koios/provider";
import handler from "@/pages/api/koios";
import { createMockResponse, makeApiRequest } from "./apiTestUtils";
import { address, ctx, transaction, output } from "./fixtures/tx-risk";

const original = global.fetch;
const mock = jest.fn<typeof fetch>();
const hash = "aa".repeat(32),
  second = "bb".repeat(32),
  policy = "ab".repeat(28);
const own = address("own");
const stake = bech32.encode(
  "stake_test",
  bech32.toWords(Uint8Array.from([224, ...Array<number>(28).fill(1)])),
);
const row = {
  tx_hash: hash,
  tx_index: 0,
  payment_addr: { bech32: own },
  value: "3000000",
  asset_list: [],
  datum_hash: null,
  inline_datum: null,
  reference_script: null,
};
const live = { ...row, address: own, is_spent: false };
const tx = {
  tx_hash: hash,
  block_height: 7,
  tx_block_index: 1,
  tx_timestamp: 1,
  inputs: [row],
  outputs: [row],
  collateral_inputs: [],
  reference_inputs: [],
  collateral_output: null,
  fee: "200000",
  deposit: "0",
  withdrawals: [],
  certificates: [],
  assets_minted: [],
  plutus_contracts: [],
};
const page = (rows: unknown[], range: string) =>
  Response.json(rows, { headers: { "Content-Range": range } });
const provider = getProvider(0);
beforeEach(() => {
  global.fetch = mock.mockReset();
  resetLabel1854Cache();
});
afterEach(() => {
  global.fetch = original;
});

it("aggregates all pages exactly, including empty asset names, and never returns a partial balance", async () => {
  const a = {
    ...live,
    asset_list: [
      { policy_id: policy, asset_name: "", quantity: "9007199254740993" },
    ],
  };
  const path = "/addresses/" + own + "/";
  mock
    .mockResolvedValueOnce(page([a], "0-0/2"))
    .mockResolvedValueOnce(page([{ ...a, tx_index: 1 }], "1-1/2"));
  await expect(provider.get(path)).resolves.toEqual({
    address: own,
    amount: [
      { unit: "lovelace", quantity: "6000000" },
      { unit: policy, quantity: "18014398509481986" },
    ],
  });
  mock
    .mockResolvedValueOnce(page([a], "0-0/2"))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  await expect(provider.get(path)).rejects.toMatchObject({ status: 429 });
  mock.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(provider.get(path)).rejects.toMatchObject({ status: 502 });
  mock.mockResolvedValueOnce(Response.json([]));
  await expect(provider.get(path)).resolves.toMatchObject({ amount: [] });
});

it.each([true, false])(
  "shares the risk resolver's one address retry, recovery %s",
  async (recover) => {
    let reads = 0;
    const outputs = [row, { ...row, tx_index: 1 }];
    mock.mockImplementation(async (url) => {
      if (typeof url === "string" && url.includes("/tx_info?"))
        return Response.json([{ tx_hash: hash, outputs }]);
      reads++;
      if (!recover || reads === 1) return new Response(null, { status: 429 });
      return Response.json([live, { ...live, tx_index: 1 }]);
    });
    const result = await resolveTransactionRisks(
      transaction({
        spending: outputs.map((r) => ({
          txHash: hash,
          outputIndex: r.tx_index,
        })),
        outputs: [output(own)],
      }),
      ctx,
      provider,
    );
    expect(reads).toBe(2);
    expect(result.status).toBe(recover ? "complete" : "incomplete");
  },
);

it("matches unordered details by ID and orders a split block by ledger index", async () => {
  const ids = [hash, second].map((tx_hash) => ({
    tx_hash,
    block_height: 7,
    block_time: 1,
  }));
  mock
    .mockResolvedValueOnce(page(ids, "0-1/2"))
    .mockResolvedValueOnce(Response.json(ids))
    .mockResolvedValueOnce(
      Response.json([{ ...tx, tx_hash: second, tx_block_index: 3 }, tx]),
    );
  const result = await provider.fetchHistory(own, 1, 1);
  expect(result.map((r) => r.tx.tx_hash)).toEqual([second]);
  expect(mock.mock.calls[2]?.[1]?.body).toContain('"_inputs":true');
});

it("keeps listed transactions when a detail is missing or malformed", async () => {
  const third = "cc".repeat(32);
  mock
    .mockResolvedValueOnce(
      Response.json([
        { tx_hash: second, block_height: 8, block_time: 2 },
        { tx_hash: hash, block_height: 7, block_time: 1 },
        { tx_hash: third, block_height: 7, block_time: 1 },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json([
        {
          ...tx,
          tx_hash: third,
          tx_block_index: 3,
          collateral_output: { ...row, asset_list: "bad JSON" },
        },
        tx,
      ]),
    );
  const result = await provider.fetchHistory(own);
  expect(result.map((r) => r.tx.tx_hash)).toEqual([second, third, hash]);
  expect(result[0]).toMatchObject({
    tx: { tx_hash: second, block_height: 8, block_time: 2, tx_index: -1 },
    utxos: { hash: second, inputs: [], outputs: [] },
  });
  expect(result[1]).toMatchObject({
    tx: { tx_hash: third, tx_index: 3 },
    utxos: { hash: third, inputs: [], outputs: [] },
  });
  expect(result[2]?.utxos.outputs).toHaveLength(1);
  expect(result[2]?.utxos.inputs).toHaveLength(1);
});

it("keeps summaries for a failed detail batch and still loads later batches", async () => {
  const listed = Array.from({ length: 26 }, (_, i) => ({
    tx_hash: i === 25 ? hash : i.toString(16).padStart(64, "0"),
    block_height: 32 - i,
    block_time: 26 - i,
  }));
  // Detail batches run concurrently, so answer by content, not call order.
  mock.mockImplementation(async (url, init) => {
    if (String(url).includes("/address_txs?")) return Response.json(listed);
    return String(init?.body).includes(hash)
      ? Response.json([tx])
      : new Response(null, { status: 403 });
  });
  const result = await provider.fetchHistory(own);
  expect(result).toHaveLength(26);
  expect(result[0]?.utxos).toEqual({
    hash: listed[0]!.tx_hash,
    inputs: [],
    outputs: [],
  });
  expect(result[25]?.utxos.outputs).toHaveLength(1);
  // Listing failures and direct UTxO lookups must still reject.
  mock
    .mockReset()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json([]));
  await expect(provider.fetchHistory(own)).rejects.toMatchObject({
    status: 403,
  });
  await expect(provider.get(`/txs/${hash}/utxos`)).rejects.toMatchObject({
    status: 404,
  });
});

it("requests a full page's detail batches together and keeps listing order", async () => {
  // One block, one ledger index: the sort ties on every row, so only the
  // order batches are joined in can keep the listing order.
  const listed = Array.from({ length: 100 }, (_, i) => ({
    tx_hash: (i + 1).toString(16).padStart(64, "0"),
    block_height: 200,
    block_time: 200,
  }));
  // Hold every tx_info answer until all four batches have been requested: a
  // serial loop never gets past the first one, so this would time out.
  const held: Array<() => void> = [];
  const allRequested = new Promise<void>((resolve) => {
    mock.mockImplementation(async (url, init) => {
      if (String(url).includes("/address_txs?")) return Response.json(listed);
      const { _tx_hashes } = JSON.parse(String(init?.body)) as {
        _tx_hashes: string[];
      };
      await new Promise<void>((release) => {
        held.push(release);
        if (held.length === 4) resolve();
      });
      return Response.json(
        _tx_hashes.map((tx_hash) => ({ ...tx, tx_hash, tx_block_index: 0 })),
      );
    });
  });
  const pending = provider.fetchHistory(own, 1, 100);
  await allRequested;
  // Release the last batch first, so joining in completion order would fail.
  held.reverse().forEach((release) => release());
  const result = await pending;
  expect(result.map((r) => r.tx.tx_hash)).toEqual(
    listed.map((r) => r.tx_hash),
  );
  expect(result.every((r) => r.utxos.outputs.length === 1)).toBe(true);
  expect(
    mock.mock.calls.filter(([url]) => String(url).includes("/tx_info?")),
  ).toHaveLength(4);
});

it("reads both boundary blocks of a middle page together", async () => {
  const at = (n: number, block_height: number) => ({
    tx_hash: n.toString(16).padStart(64, "0"),
    block_height,
    block_time: block_height,
  });
  // Page 2 of size 2, descending: the window (offset 1, count 4) shows
  // block 9 straddling the start and block 7 straddling the end.
  const window = [at(1, 9), at(2, 9), at(3, 7), at(4, 7)];
  const blocks: Record<string, unknown[]> = {
    "eq.9": [at(1, 9), at(2, 9)],
    "eq.7": [at(3, 7), at(4, 7)],
  };
  let waiting = 0;
  let release!: () => void;
  const bothRequested = new Promise<void>((resolve) => (release = resolve));
  mock.mockImplementation(async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/tx_info")) {
      const { _tx_hashes } = JSON.parse(String(init?.body)) as {
        _tx_hashes: string[];
      };
      return Response.json(_tx_hashes.map((tx_hash) => ({ ...tx, tx_hash })));
    }
    const height = u.searchParams.get("block_height");
    if (!height) return Response.json(window);
    if (++waiting === 2) release();
    await bothRequested;
    return Response.json(blocks[height]);
  });
  const result = await provider.fetchHistory(own, 2, 2);
  expect(result.map((r) => r.tx.tx_hash)).toEqual([
    at(2, 9).tx_hash,
    at(3, 7).tx_hash,
  ]);
});

it("keeps CI balance totals exact and reports provider failures separately", async () => {
  const context: CIBootstrapContext = {
    schemaVersion: 3,
    createdAt: new Date().toISOString(),
    apiBaseUrl: "http://localhost",
    networkId: 0,
    walletTypes: ["legacy"],
    wallets: [
      { type: "legacy", walletId: "test", walletAddress: own, signerAddresses: [] },
    ],
    bots: [],
    signerAddresses: [],
    signerStakeAddresses: [],
  };
  mock
    .mockResolvedValueOnce(Response.json([
      { ...live, value: "9007199254740993" },
      { ...live, tx_index: 1, value: "10" },
    ]))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const summary = await collectWalletBalanceSummary(context);
  expect(summary.byWalletId.test).toMatchObject({
    lovelace: "9007199254741003",
    utxoCount: 2,
  });
  const failed = await collectWalletBalanceSummary(context);
  expect(failed.error).toBeTruthy();
  expect(failed.byWalletId).toEqual({});
});

it("only accepts confirmed valid ordinary inputs as Plutus spend evidence", async () => {
  const confirmed = {
    ...tx,
    block_hash: second,
    valid_contract: true,
    collateral_inputs: [{ ...row, tx_index: 1 }],
    reference_inputs: [{ ...row, tx_index: 2 }],
  };
  mock
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([confirmed]))
    .mockResolvedValueOnce(Response.json([{ ...confirmed, valid_contract: false }]))
    .mockResolvedValueOnce(Response.json([{ ...confirmed, valid_contract: null }]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(confirmedPreprodTransaction(hash)).resolves.toBeUndefined();
  const result = await confirmedPreprodTransaction(hash);
  expect(result?.inputs.map((input) => input.output_index)).toEqual([0]);
  expect(result).toMatchObject({ block: second, fees: tx.fee, valid_contract: true });
  await expect(confirmedPreprodTransaction(hash)).rejects.toThrow(/failed script/);
  await expect(confirmedPreprodTransaction(hash)).rejects.toThrow(/Missing transaction validity/);
  await expect(confirmedPreprodTransaction(hash)).rejects.toMatchObject({ status: 403 });
});

it("keeps script failures limited to consumed collateral and the return", async () => {
  const body = csl.Transaction.from_hex(transaction());
  body.set_is_valid(false);
  const cbor = body.to_hex(),
    id = resolveTxHash(cbor);
  const failed = {
    ...tx,
    tx_hash: id,
    collateral_inputs: [{ ...row, tx_hash: second }],
    collateral_output: { ...row, value: "2000000", asset_list: "[]" },
    certificates: [
      { index: 0, type: "stake_registration", info: { stake_address: stake } },
    ],
    assets_minted: [{}],
    plutus_contracts: [{}],
  };
  mock
    .mockResolvedValueOnce(Response.json([failed]))
    .mockResolvedValueOnce(Response.json([{ tx_hash: id, cbor }]));
  const data = await provider.fetchTxFlowData(id);
  expect(data.info).toMatchObject({
    valid_contract: false,
    stake_cert_count: 0,
    asset_mint_or_burn_count: 0,
  });
  const flow = onChainTxToTokenFlow(data, {
    labelAddress: () => ({ label: "", type: "unknown" }),
  });
  expect(
    flow.edges
      .filter((e) => e.kind === "input" || e.kind === "output")
      .map((e) => e.label),
  ).toEqual(["Collateral consumed", "Collateral return"]);
  mock
    .mockResolvedValueOnce(Response.json([failed]))
    .mockResolvedValueOnce(
      Response.json([{ tx_hash: id, cbor, valid_contract: true }]),
    );
  await expect(provider.fetchTxFlowData(id)).rejects.toThrow(/Conflicting/);
});

it("maps stake certificates and separates reference inputs, deposits and withdrawals", async () => {
  mock.mockResolvedValueOnce(
    Response.json([
      {
        ...tx,
        deposit: "-2000000",
        reference_inputs: [{ ...row, tx_hash: second }],
        withdrawals: [{ stake_addr: stake, amount: "24" }],
        certificates: [
          {
            index: 2,
            type: "delegation",
            info: { stake_address: stake, pool: "pool1" },
          },
          {
            index: 1,
            type: "stake_deregistration",
            info: { stake_address: stake },
          },
        ],
      },
    ]),
  );
  const result = await provider.fetchTxFlowData(hash);
  expect(result.utxos.inputs[1]?.reference).toBe(true);
  expect(result.info.deposit).toBe("-2000000");
  expect(result.withdrawals).toEqual([{ address: stake, amount: "24" }]);
  expect(result.delegations?.[0]).toMatchObject({
    cert_index: 2,
    pool_id: "pool1",
  });
  expect(result.stakes?.[0]).toMatchObject({
    cert_index: 1,
    registration: false,
  });
});

it("joins a paged label sweep, sorts tied registrations oldest first and verifies native scripts", async () => {
  mock
    .mockResolvedValueOnce(page([{ tx_hash: hash }], "0-0/2"))
    .mockResolvedValueOnce(page([{ tx_hash: second }], "1-1/2"))
    .mockResolvedValueOnce(
      Response.json([
        { ...tx, metadata: { "1854": { participants: { a: {} } } } },
        {
          ...tx,
          tx_hash: second,
          tx_block_index: 0,
          metadata: { "1854": { participants: { b: {} } } },
        },
      ]),
    );
  const snapshots = await Promise.all(
    [1, 2].map(() => getLabel1854Registrations(0, () => provider)),
  );
  expect(snapshots[0]).toBe(snapshots[1]);
  expect(snapshots[0]?.items).toEqual([
    { tx_hash: second, json_metadata: { participants: { b: {} } } },
    { tx_hash: hash, json_metadata: { participants: { a: {} } } },
  ]);
  expect(mock).toHaveBeenCalledTimes(3);
  const script = csl.NativeScript.new_script_pubkey(
    csl.ScriptPubkey.new(csl.Ed25519KeyHash.from_hex(policy)),
  );
  const scriptHash = script.hash().to_hex(),
    path = "/scripts/" + scriptHash + "/json";
  const native = {
    script_hash: scriptHash,
    type: "timelock",
    bytes: script.to_hex(),
  };
  mock.mockResolvedValueOnce(Response.json([native]));
  await expect(provider.get(path)).resolves.toEqual({
    json: { type: "sig", keyHash: policy },
  });
  mock.mockResolvedValueOnce(
    Response.json([
      { ...native, value: { type: "sig", keyHash: "cd".repeat(28) } },
    ]),
  );
  await expect(provider.get(path)).rejects.toThrow(/mismatch/);
  mock.mockResolvedValueOnce(
    Response.json([{ script_hash: scriptHash, type: "plutusV3" }]),
  );
  await expect(provider.get(path)).resolves.toEqual({ json: null });
});

it("distinguishes total, earned, withdrawn and available amounts and discards stale delegation", async () => {
  const data = {
    stake_address: stake,
    status: "registered",
    delegated_pool: "pool",
    delegated_drep: "drep_always_abstain",
    total_balance: "12",
    withdrawals: "4",
    rewards: "7",
    rewards_available: "3",
  };
  mock
    .mockResolvedValueOnce(Response.json([data]))
    .mockResolvedValueOnce(
      Response.json([{ ...data, status: "not registered" }]),
    )
    .mockResolvedValueOnce(
      Response.json([{ ...data, delegated_drep: "drep_always_no_confidence" }]),
    );
  await expect(provider.get("/accounts/" + stake)).resolves.toMatchObject({
    active: true,
    pool_id: "pool",
    drep_id: data.delegated_drep,
    controlled_amount: "12",
    withdrawals_sum: "4",
    rewards_sum: "7",
    withdrawable_amount: "3",
  });
  await expect(fetchVoteDelegation(provider, stake)).resolves.toBeNull();
  await expect(fetchVoteDelegation(provider, stake)).resolves.toBe(
    "drep_always_no_confidence",
  );
});

it("converts saturation once, preserves null and matches pool details by ID", async () => {
  const pool = {
    pool_id_hex: policy,
    active_stake: "1",
    live_stake: "2",
    block_count: 9,
    pledge: "3",
    fixed_cost: "4",
    margin: 0.1,
    meta_url: null,
    meta_hash: null,
    meta_json: null,
  };
  mock
    .mockResolvedValueOnce(
      Response.json([{ pool_id_bech32: "a" }, { pool_id_bech32: "b" }]),
    )
    .mockResolvedValueOnce(
      Response.json([
        { ...pool, pool_id_bech32: "b", live_saturation: null },
        { ...pool, pool_id_bech32: "a", live_saturation: 112.5 },
      ]),
    );
  await expect(
    provider.get("/pools/extended?page=2&count=2"),
  ).resolves.toMatchObject([
    { pool_id: "a", hex: policy, live_saturation: 1.125 },
    { pool_id: "b", live_saturation: null },
  ]);
  expect(mock.mock.calls[0]?.[0]).toContain("offset=2");
});

it("keeps asset registry and CIP-25 metadata separate and orders mints before later burns", async () => {
  const asset = {
    policy_id: policy,
    asset_name: "",
    total_supply: "1",
    minting_tx_hash: hash,
    fingerprint: "asset1",
    token_registry_metadata: { decimals: 0 },
    minting_tx_metadata: {
      "721": { [policy]: { "": { name: "Example" } }, version: "1.0" },
    },
  };
  mock.mockResolvedValueOnce(Response.json([asset])).mockResolvedValueOnce(
    Response.json([
      {
        ...asset,
        minting_txs: [
          { tx_hash: second, quantity: "-1", block_time: 2 },
          { tx_hash: hash, quantity: "1", block_time: 1 },
        ],
      },
    ]),
  );
  await expect(provider.get("/assets/" + policy)).resolves.toMatchObject({
    asset_name: "",
    metadata: { decimals: 0 },
    onchain_metadata: { name: "Example" },
  });
  await expect(assetHistory(0, policy)).resolves.toEqual([
    { tx_hash: hash, action: "minted" },
    { tx_hash: second, action: "burned" },
  ]);
});

it("resolves a Mainnet handle under the original policy and checks the returned network", async () => {
  const mainnet = getProvider(1);
  const holder = address("key", 1);
  mock
    .mockResolvedValueOnce(Response.json([{ payment_address: holder }]))
    .mockResolvedValueOnce(Response.json([{ payment_address: own }]));
  await expect(mainnet.fetchHandleAddress("$mesh")).resolves.toBe(holder);
  const request = mock.mock.calls[0]?.[0];
  if (typeof request !== "string") throw new Error("Expected a Koios URL");
  const url = new URL(request);
  expect(url.pathname).toMatch(/\/asset_addresses$/);
  expect(url.searchParams.get("_asset_policy")).toBe(
    "f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a",
  );
  expect(url.searchParams.get("_asset_name")).toBe("6d657368");
  await expect(mainnet.fetchHandleAddress("mesh")).rejects.toMatchObject({
    status: 502,
  });
});

it("uses a network-specific UTXOS fetcher and prevents arbitrary or mixed-network wallet reads", async () => {
  for (const network of [0, 1]) {
    mock.mockResolvedValueOnce(Response.json([]));
    await utxosFetcher(network).fetchAddressUTxOs(address("key", network));
    expect(mock.mock.calls[network]?.[0]).toBe("/api/koios");
    expect(mock.mock.calls[network]?.[1]?.body).toContain(
      '"network":' + network,
    );
  }
  for (const body of [
    { network: 1, operation: "account", stake },
    {
      network: 0,
      operation: "history",
      address: own,
      page: 1,
      count: 101,
      order: "desc",
    },
    { network: 0, operation: "asset", unit: policy, path: "/tip" },
    { network: 0, operation: "handle", unit: policy },
  ]) {
    const res = createMockResponse();
    await handler(
      makeApiRequest({
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      res,
    );
    expect(res.statusCode).toBe(400);
  }
  expect(mock).toHaveBeenCalledTimes(2);
});
