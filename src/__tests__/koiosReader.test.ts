import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { bech32 } from "@scure/base";
import { unstable_cache } from "next/cache";
import { cachedFetchAddressUTxOs } from "@/utils/blockchain-cache";
import { getKoiosReader } from "@/lib/server/koios/reader";
import {
  koiosBase,
  koiosRows,
  transactionRequest,
  txInfoRows,
} from "@/lib/server/koios/transport";
import { getBrowserKoiosReader } from "@/lib/koios/client";
import { createMockResponse, makeApiRequest } from "./apiTestUtils";
import handler from "@/pages/api/koios";

jest.mock("next/cache", () => ({
  unstable_cache: jest.fn((read: unknown) => read),
}));

const originalFetch = global.fetch;
const fetchMock = jest.fn<typeof fetch>();
const previousEnv = process.env;
const hash = "ab".repeat(32);
const main = koiosBase(1)!;
const preprod = koiosBase(0)!;
const payment = (id: number) =>
  bech32.encode(
    id ? "addr" : "addr_test",
    bech32.toWords(
      Uint8Array.from([96 + id, ...new Array<number>(28).fill(1)]),
    ),
    120,
  );
const address = payment(0);
const reader = getKoiosReader(0);
const request = { network: 0, operation: "addressUTxOs", address };
const policy = "ab".repeat(28);
const row = {
  address,
  tx_hash: hash,
  tx_index: 0,
  value: "5000000",
  asset_list: [
    { policy_id: policy, asset_name: "", quantity: "9007199254740993" },
  ],
  datum_hash: null,
  inline_datum: null,
  reference_script: null,
  is_spent: false,
};

function reply(rows: unknown, range?: string) {
  return Response.json(rows, {
    headers: range ? { "Content-Range": range } : {},
  });
}

beforeEach(() => {
  global.fetch = fetchMock.mockReset();
  process.env = {
    ...previousEnv,
    KOIOS_TOKEN: " shared-test ",
  };
});
afterEach(() => {
  global.fetch = originalFetch;
  process.env = previousEnv;
});

it("rejects bad networks, checksummed addresses on the wrong network and malformed refs before fetch", async () => {
  expect(() => getKoiosReader(2)).toThrow();
  expect(koiosBase("constructor")).toBeUndefined();
  expect(koiosBase(["0"])).toBeUndefined();
  await expect(reader.fetchAddressUTxOs(payment(1))).rejects.toThrow();
  await expect(reader.fetchAddressUTxOs(address + "a")).rejects.toThrow();
  await expect(reader.fetchUTxOs("../accounts")).rejects.toThrow();
  await expect(reader.fetchUTxOs(hash, -1)).rejects.toThrow();
  await expect(
    koiosRows(main + ".invalid", { endpoint: "tx_info", query: {} }),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("uses a shared bearer token for reads on each network without redirects or caching", async () => {
  fetchMock
    .mockResolvedValueOnce(reply([], "*/0"))
    .mockResolvedValueOnce(reply([], "*/0"));
  await reader.fetchAddressUTxOs(address);
  await getKoiosReader(1).fetchAddressUTxOs(payment(1));
  for (const [i, base] of [
    [0, "https://preprod.koios.rest/api/v1"],
    [1, "https://api.koios.rest/api/v1"],
  ] as const) {
    const [url, init] = fetchMock.mock.calls[i]!;
    expect(typeof url === "string" && url.split("?")[0]).toBe(
      base + "/address_utxos",
    );
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { Authorization: "Bearer shared-test" },
      body: JSON.stringify({ _addresses: [payment(i)], _extended: true }),
    });
  }
});

it("uses the same optional token for transaction requests on both networks", async () => {
  fetchMock.mockImplementation(async () => reply({}));
  for (const network of [0, 1] as const) {
    await transactionRequest(network, { endpoint: "cli_protocol_params" });
    expect(fetchMock).toHaveBeenLastCalledWith(
      koiosBase(network) + "/cli_protocol_params",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer shared-test" }),
      }),
    );
  }
  process.env.KOIOS_TOKEN = "  ";
  await transactionRequest(1, { endpoint: "cli_protocol_params" });
  expect(fetchMock.mock.calls[2]![1]?.headers).not.toHaveProperty("Authorization");
});

it("separates Koios network cache keys before reading cached balances", async () => {
  fetchMock.mockResolvedValueOnce(reply([])).mockResolvedValueOnce(reply([]));
  await cachedFetchAddressUTxOs(reader, address, 0);
  await cachedFetchAddressUTxOs(getKoiosReader(1), payment(1), 1);
  await expect(cachedFetchAddressUTxOs(reader, address, 1)).rejects.toThrow(
    "network mismatch",
  );
  expect(
    jest.mocked(unstable_cache).mock.calls.map((call) => call[1]?.[0]),
  ).toEqual([
    expect.stringContaining("koios-v1_0_"),
    expect.stringContaining("koios-v1_1_"),
  ]);
});

it("preserves large token amounts, empty asset names and stable ties across capped pages", async () => {
  delete process.env.KOIOS_TOKEN;
  fetchMock
    .mockResolvedValueOnce(reply([row], "0-0/2"))
    .mockResolvedValueOnce(
      reply([{ ...row, tx_index: 1, asset_list: [] }], "1-1/2"),
    );
  const result = await reader.fetchAddressUTxOs(address, policy);
  expect(result).toEqual([
    {
      input: { txHash: hash, outputIndex: 0 },
      output: {
        address,
        amount: [
          { unit: "lovelace", quantity: "5000000" },
          { unit: policy, quantity: "9007199254740993" },
        ],
      },
    },
  ]);
  expect(fetchMock.mock.calls[0]![1]?.headers).not.toHaveProperty(
    "Authorization",
  );
  const query = new URL(fetchMock.mock.calls[1]![0] as string).searchParams;
  expect(query.get("offset")).toBe("1");
  expect(query.get("order")).toBe("tx_hash.asc,tx_index.asc");
});

it("stops on the exact last row and fails on partial, repeated or shifting pages", async () => {
  const read = () =>
    koiosRows(preprod, {
      endpoint: "proposal_list",
      query: { order: "proposal_id.asc" },
      retry: false,
    });
  fetchMock.mockResolvedValueOnce(reply(new Array(500).fill({}), "0-499/500"));
  expect(await read()).toHaveLength(500);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  for (const last of [
    reply([], "*/2"),
    reply([row], "0-0/2"),
    reply([row], "1-1/3"),
    reply([row], "1-1/2"),
  ]) {
    fetchMock
      .mockResolvedValueOnce(reply([row], "0-0/2"))
      .mockResolvedValueOnce(last);
    await expect(reader.fetchAddressUTxOs(address)).rejects.toMatchObject({
      status: 502,
    });
  }
  fetchMock
    .mockResolvedValueOnce(reply([row], "0-0/2"))
    .mockResolvedValueOnce(new Response("", { status: 503 }));
  await expect(reader.fetchAddressUTxOs(address)).rejects.toMatchObject({
    status: 503,
  });
  expect(fetchMock).toHaveBeenCalledTimes(11);
});

it("never treats spent, malformed or unrelated outputs as an empty balance", async () => {
  for (const bad of [
    { is_spent: true },
    { tx_index: -1 },
    { address: payment(1) },
    { asset_list: undefined },
    { value: 1 },
    { reference_script: { hash: policy } },
  ]) {
    fetchMock.mockResolvedValueOnce(reply([{ ...row, ...bad }]));
    await expect(reader.fetchAddressUTxOs(address)).rejects.toMatchObject({
      status: 502,
    });
  }
});

it("reads historical outputs by ledger index, including inline datum and reference script", async () => {
  const ref = {
    type: "plutusV2",
    bytes: "480100002221200101",
    hash: "3a888d65f16790950a72daee1f63aa05add6d268434107cfa5b67712",
  };
  const output = {
    ...row,
    tx_index: 4,
    payment_addr: { bech32: address },
    datum_hash: hash,
    inline_datum: { bytes: "d87980" },
    reference_script: ref,
  };
  fetchMock.mockResolvedValueOnce(
    reply([{ tx_hash: hash, outputs: [output] }]),
  );
  const result = await reader.fetchUTxOs(hash, 4);
  expect(result[0]).toMatchObject({
    input: { outputIndex: 4 },
    output: {
      address,
      dataHash: hash,
      plutusData: "d87980",
      scriptHash: ref.hash,
      scriptRef: expect.any(String),
    },
  });
  fetchMock.mockResolvedValueOnce(reply([]));
  expect(await reader.fetchUTxOs(hash)).toEqual([]);
});

it("includes a separate historical collateral return by its exact output index", async () => {
  const output = { ...row, payment_addr: { bech32: address } };
  const collateral = {
    ...output,
    tx_index: 4,
    value: "2000000",
    asset_list: JSON.stringify(row.asset_list),
  };
  const tx = {
    tx_hash: hash,
    outputs: [output],
    collateral_output: collateral,
  };
  fetchMock
    .mockResolvedValueOnce(reply([tx]))
    .mockResolvedValueOnce(
      reply([
        { ...tx, collateral_output: [{ ...collateral, asset_list: [] }] },
      ]),
    )
    .mockResolvedValueOnce(reply([tx]));
  const all = await reader.fetchUTxOs(hash);
  expect(all.map((u) => u.input.outputIndex)).toEqual([0, 4]);
  expect(all[1]?.output.amount).toEqual([
    { unit: "lovelace", quantity: "2000000" },
    { unit: policy, quantity: "9007199254740993" },
  ]);
  await expect(reader.fetchUTxOs(hash, 4)).resolves.toMatchObject([
    {
      input: { txHash: hash, outputIndex: 4 },
      output: { address, amount: [{ unit: "lovelace", quantity: "2000000" }] },
    },
  ]);
  await expect(reader.fetchUTxOs(hash, 1)).resolves.toEqual([]);
});

it("validates collateral returns like all other historical outputs", async () => {
  const output = { ...row, payment_addr: { bech32: address } };
  fetchMock.mockResolvedValueOnce(
    reply([
      { tx_hash: hash, outputs: [], collateral_output: [output, output] },
    ]),
  );
  await expect(reader.fetchUTxOs(hash)).rejects.toMatchObject({ status: 502 });
  for (const invalid of [
    { tx_index: 0 },
    { tx_hash: "cd".repeat(32) },
    { payment_addr: { bech32: payment(1) } },
    { asset_list: "bad JSON" },
  ]) {
    fetchMock.mockResolvedValueOnce(
      reply([
        {
          tx_hash: hash,
          outputs: [output],
          collateral_output: { ...output, tx_index: 1, ...invalid },
        },
      ]),
    );
    await expect(reader.fetchUTxOs(hash)).rejects.toMatchObject({
      status: 502,
    });
  }
});

it("shares pending historical reads per network and evicts failures before retry", async () => {
  fetchMock
    .mockResolvedValueOnce(new Response("", { status: 403 }))
    .mockResolvedValueOnce(reply([]))
    .mockResolvedValueOnce(reply([]));
  const results = await Promise.allSettled([
    reader.fetchUTxOs(hash, 1),
    reader.fetchUTxOs(hash, 2),
    getKoiosReader(1).fetchUTxOs(hash, 1),
  ]);
  expect(results).toMatchObject([
    { status: "rejected", reason: { status: 403 } },
    { status: "rejected", reason: { status: 403 } },
    { status: "fulfilled", value: [] },
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(await reader.fetchUTxOs(hash, 1)).toEqual([]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("splits an oversized tx_info batch, matches by hash and reports missing IDs", async () => {
  const b = "bc".repeat(32),
    c = "cd".repeat(32),
    d = "de".repeat(32);
  fetchMock
    .mockResolvedValueOnce(new Response("", { status: 413 }))
    .mockResolvedValueOnce(reply([{ tx_hash: b }, { tx_hash: hash }]))
    .mockResolvedValueOnce(reply([{ tx_hash: d }]));
  const result = await txInfoRows(main, [hash, b, c, d], {});
  expect(result.rows.map((r) => r.tx_hash)).toEqual([hash, b, d]);
  expect(result.missing).toEqual([c]);
  expect(fetchMock.mock.calls[2]?.[1]?.body).toBe(
    JSON.stringify({ _tx_hashes: [c, d] }),
  );
  fetchMock.mockResolvedValueOnce(reply([{ tx_hash: b }]));
  await expect(reader.fetchUTxOs(hash)).rejects.toMatchObject({ status: 502 });
});

it("respects Retry-After and leaves address retries to the risk resolver", async () => {
  const busy = (delay: string) =>
    new Response("sensitive", {
      status: 429,
      headers: { "Retry-After": delay },
    });
  fetchMock
    .mockResolvedValueOnce(busy("60"))
    .mockResolvedValueOnce(busy("0"))
    .mockResolvedValueOnce(reply([]))
    .mockResolvedValueOnce(busy("0"));
  await expect(reader.fetchUTxOs(hash)).rejects.toMatchObject({
    status: 429,
    retryAfterMs: 60000,
  });
  expect(await reader.fetchUTxOs(hash)).toEqual([]);
  await expect(reader.fetchAddressUTxOs(address)).rejects.toMatchObject({
    status: 429,
  });
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it("bounds concurrent reads across independent readers on the same network", async () => {
  let active = 0,
    peak = 0;
  fetchMock.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    return reply([]);
  });
  await Promise.all(
    Array.from({ length: 16 }, () =>
      getKoiosReader(0).fetchAddressUTxOs(address),
    ),
  );
  expect(peak).toBe(8);
});

it("keeps browser operations same-origin and free of tokens", async () => {
  fetchMock.mockResolvedValueOnce(reply([]));
  await getBrowserKoiosReader(0).fetchAddressUTxOs(address);
  expect(fetchMock).toHaveBeenCalledWith("/api/koios", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "addressUTxOs", network: 0, address }),
  });
});

async function route(
  body: unknown,
  method = "POST",
  type = "application/json",
  headers: Record<string, string> = {},
) {
  const res = createMockResponse();
  await handler(
    makeApiRequest({
      method,
      headers: { "content-type": type, ...headers },
      body,
    }),
    res,
  );
  return res;
}

it("rejects unexpected operations, fields, oversized bodies, methods and media types", async () => {
  expect((await route(request, "OPTIONS")).statusCode).toBe(200);
  expect((await route(request, "GET")).statusCode).toBe(405);
  expect((await route(request, "POST", "text/plain")).statusCode).toBe(415);
  expect(
    (await route({ ...request, address: "x".repeat(2049) })).statusCode,
  ).toBe(413);
  for (const body of [
    { ...request, network: 1 },
    { ...request, operation: "submittx" },
    { ...request, url: "https://example.org" },
    { ...request, query: { limit: 5 } },
  ]) {
    expect((await route(body)).statusCode).toBe(400);
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it("denies cross-origin access and limits requests per IP before any upstream call", async () => {
  const denied = await route(request, "OPTIONS", undefined, {
    host: "wallet.example",
    origin: "https://other.example",
  });
  expect(denied.statusCode).toBe(403);
  const headers = {
    "x-real-ip": "192.0.2.11",
    host: "wallet.example",
    origin: "https://wallet.example",
  };
  for (let i = 0; i < 300; i++) {
    expect((await route({}, "POST", undefined, headers)).statusCode).toBe(400);
  }
  const limited = await route(request, "POST", undefined, headers);
  expect(limited.statusCode).toBe(429);
  expect(limited.setHeader).toHaveBeenCalledWith(
    "Retry-After",
    expect.any(String),
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it("distinguishes empty results from failures without disclosing upstream secrets", async () => {
  fetchMock
    .mockResolvedValueOnce(reply([]))
    .mockResolvedValueOnce(new Response("secret", { status: 401 }));
  const empty = await route(request);
  expect(empty.statusCode).toBe(200);
  expect(empty.json).toHaveBeenCalledWith([]);
  const failed = await route(request);
  expect(failed.statusCode).toBe(502);
  expect(failed.json).toHaveBeenCalledWith({ error: "Chain read failed" });
});
