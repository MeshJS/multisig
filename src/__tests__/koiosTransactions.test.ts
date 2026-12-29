import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { resolveTxHash, toScriptRef } from "@meshsdk/core-cst";
import { getTxBuilder } from "@/utils/get-tx-builder";
import { completeTxWithFreshCostModels } from "@/lib/completeTxWithFreshCostModels";
import { evaluate } from "@/lib/server/koios/evaluate";
import { submitOnce } from "@/lib/server/koios/submission";
import { parameters } from "@/lib/server/koios/parameters";
import {
  getBrowserKoiosSubmitter,
  transactionProvider,
} from "@/lib/koios/provider";
import {
  LedgerRejection,
  SubmissionUnknown,
  meshModels,
} from "@/lib/koios/transactions";
import {
  address,
  contractReviewTransaction,
  HUGE_QUANTITY,
  output,
  transaction,
  scriptInput,
} from "./fixtures/tx-risk";
import { createMockResponse, makeApiRequest } from "./apiTestUtils";
import handler from "@/pages/api/koios-transaction";

const original = global.fetch;
const mock = jest.fn<typeof fetch>();
beforeEach(() => {
  global.fetch = mock.mockReset();
});
afterEach(() => {
  global.fetch = original;
});

const models = {
  PlutusV1: Array<number>(332).fill(1),
  PlutusV2: Array<number>(332).fill(2),
  PlutusV3: Array<number>(350).fill(3),
};
const params = {
  min_fee_a: 44,
  min_fee_b: 155381,
  max_block_size: 90112,
  max_tx_size: 16384,
  max_bh_size: 1100,
  key_deposit: "2000000",
  pool_deposit: "500000000",
  decentralisation: 0,
  min_pool_cost: "170000000",
  price_mem: 0.0577,
  price_step: 0.0000721,
  max_tx_ex_mem: 16500000,
  max_tx_ex_steps: 10000000000,
  max_block_ex_mem: 72000000,
  max_block_ex_steps: 20000000000,
  max_val_size: 5000,
  collateral_percent: 150,
  max_collateral_inputs: 3,
  coins_per_utxo_size: "4310",
  min_fee_ref_script_cost_per_byte: 15,
  cost_models: models,
};
it("checks the tip, isolates both networks, rejects divergent models and invalidates a build at rollover", async () => {
  let epoch = 334;
  let valid = true;
  mock.mockImplementation(async (url) => {
    if (typeof url !== "string") throw new Error();
    if (url.includes("/tip?")) return Response.json([{ epoch_no: epoch }]);
    if (url.includes("/epoch_params?"))
      return Response.json([{ ...params, epoch_no: epoch }]);
    return Response.json({
      costModels: valid
        ? models
        : { ...models, PlutusV1: [...models.PlutusV1, 9] },
    });
  });
  const provider = await transactionProvider(0);
  expect(provider.initial.protocol).toMatchObject({
    epoch: 334,
    keyDeposit: 2000000,
    collateralPercent: 150,
    maxTxExSteps: "10000000000",
    minFeeA: 44,
    minFeeB: 155381,
    coinsPerUtxoSize: 4310,
  });
  expect(meshModels(provider.initial).map((m) => m[0])).toEqual([1, 2, 3]);
  expect(await parameters(0)).toEqual(provider.initial);
  expect(mock).toHaveBeenCalledTimes(4);
  await parameters(1);
  expect(mock).toHaveBeenCalledTimes(7);
  epoch++;
  valid = false;
  await expect(parameters(0)).rejects.toThrow(/disagree/);
  valid = true;
  await expect(provider.ensureCurrent()).rejects.toThrow(/Rebuild/);
  expect((await parameters(0)).protocol.epoch).toBe(epoch);
});

it("builds an unsigned payment from Koios parameters and a historical output", async () => {
  const hash = "aa".repeat(32);
  mock.mockImplementation(async (url) => {
    if (typeof url !== "string") throw new Error("Expected a Koios URL");
    const path = new URL(url);
    expect(path.origin).toBe("https://preprod.koios.rest");
    if (path.pathname.endsWith("/tip"))
      return Response.json([{ epoch_no: 340 }]);
    if (path.pathname.endsWith("/epoch_params"))
      return Response.json([{ ...params, epoch_no: 340 }]);
    if (path.pathname.endsWith("/cli_protocol_params"))
      return Response.json({ costModels: models });
    if (path.pathname.endsWith("/tx_info"))
      return Response.json([
        {
          tx_hash: hash,
          outputs: [
            {
              tx_hash: hash,
              tx_index: 0,
              payment_addr: { bech32: address("key") },
              value: "6000000",
              asset_list: [],
              datum_hash: null,
              inline_datum: null,
              reference_script: null,
            },
          ],
        },
      ]);
    throw new Error("Unexpected chain request");
  });
  const builder = await getTxBuilder(0);
  builder
    .txIn(hash, 0)
    .txOut(address("own"), [{ unit: "lovelace", quantity: "2000000" }])
    .changeAddress(address("key"));
  const tx = await completeTxWithFreshCostModels(builder, 0);
  expect(resolveTxHash(tx)).toMatch(/^[a-f0-9]{64}$/);
  expect(mock).toHaveBeenCalledTimes(5);
});

const spend = {
  validator: { index: 0, purpose: "spend" },
  budget: { memory: 1100, cpu: 160100 },
};
const result = (rows: unknown[]) =>
  Response.json({ jsonrpc: "2.0", id: "evaluate", result: rows });
it("preserves parent quantities, inline datum and reference bytes as exact Ogmios inputs", async () => {
  const parent = transaction({
    outputs: [output(address("known"), "5000000", true, true)],
  });
  const ref = toScriptRef({ version: "V2", code: "49480100002221200101" });
  const extra = {
    ...scriptInput,
    output: {
      ...scriptInput.output,
      scriptRef: String(ref.toCbor()),
      scriptHash: String(ref.hash()),
    },
  };
  mock.mockResolvedValueOnce(result([spend]));
  const response = await evaluate(
    0,
    contractReviewTransaction(),
    [extra],
    [parent],
  );
  expect(response).toEqual([
    { tag: "SPEND", index: 0, budget: { mem: 1100, steps: 160100 } },
  ]);
  const body = mock.mock.calls[0]![1]?.body as string;
  expect(body).toContain('"00ff":' + HUGE_QUANTITY);
  expect(body).toContain(resolveTxHash(parent));
  expect(JSON.parse(body)).toMatchObject({
    method: "evaluateTransaction",
    params: {
      additionalUtxo: [
        {
          datum: "01",
          script: { language: "plutus:v2", cbor: "480100002221200101" },
        },
        { datum: "01", value: { ada: { lovelace: 5000000 } } },
      ],
    },
  });
});
it.each(["__proto__", "ab".repeat(28) + "__proto__"])(
  "rejects invalid policy or asset keys before evaluation (%s)",
  async (unit) => {
    const input = {
      ...scriptInput,
      output: {
        ...scriptInput.output,
        amount: [...scriptInput.output.amount, { unit, quantity: "1" }],
      },
    };
    const res = createMockResponse();
    await handler(
      makeApiRequest({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: {
          operation: "evaluate",
          network: 0,
          tx: contractReviewTransaction(),
          utxos: [input],
          txs: [],
        },
      }),
      res,
    );
    expect(res.statusCode).toBe(400);
    expect(mock).not.toHaveBeenCalled();
  },
);

it("rejects RPC errors on HTTP success and incomplete, duplicated or unrelated budgets", async () => {
  for (const response of [
    Response.json({ jsonrpc: "2.0", error: { code: 3010 }, id: "evaluate" }),
    result([]),
    result([spend, spend]),
    result([{ ...spend, validator: { purpose: "mint", index: 0 } }]),
    result([{ ...spend, budget: { memory: -1, cpu: 1 } }]),
  ]) {
    mock.mockResolvedValueOnce(response);
    await expect(evaluate(0, contractReviewTransaction())).rejects.toThrow();
  }
  expect(mock).toHaveBeenCalledTimes(5);
});

it("does not expose arbitrary RPC, URLs or mixed-network additional inputs", async () => {
  for (const body of [
    { network: 0, operation: "submitTransaction", tx: "00" },
    {
      network: 1,
      operation: "evaluate",
      tx: "00",
      utxos: [scriptInput],
      txs: [],
    },
    { network: 0, operation: "parameters", url: "https://example.org" },
    {
      network: 0,
      operation: "evaluate",
      tx: "00",
      utxos: [],
      txs: [],
      method: "submitTransaction",
    },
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
  expect(mock).not.toHaveBeenCalled();
});
it("only accepts a 202 with the original body ID and sends exactly one binary POST per attempt", async () => {
  const hex = transaction(),
    hash = resolveTxHash(hex);
  mock.mockResolvedValueOnce(Response.json(hash, { status: 202 }));
  expect(await submitOnce(0, hex)).toBe(hash);
  expect(mock.mock.calls[0]).toEqual([
    "https://preprod.koios.rest/api/v1/submittx",
    expect.objectContaining({
      redirect: "error",
      method: "POST",
      headers: expect.objectContaining({ "Content-Type": "application/cbor" }),
      body: Buffer.from(hex, "hex"),
    }),
  ]);
  for (const r of [
    Response.json(hash),
    Response.json("aa".repeat(32), { status: 202 }),
    new Response("invalid", { status: 202 }),
    new Response("gateway", { status: 400 }),
    new Response("", { status: 413 }),
    new Response("", { status: 503 }),
  ]) {
    mock.mockResolvedValueOnce(r);
    await expect(submitOnce(0, hex)).rejects.toBeInstanceOf(SubmissionUnknown);
  }
  mock.mockResolvedValueOnce(
    new Response("MissingScriptWitnessesUTXOW", { status: 400 }),
  );
  await expect(submitOnce(0, hex)).rejects.toBeInstanceOf(LedgerRejection);
  expect(mock).toHaveBeenCalledTimes(8);
});

it("passes ledger errors back through the browser route for witness recovery", async () => {
  const tx = transaction();
  const res = createMockResponse();
  mock.mockResolvedValueOnce(
    new Response("MissingScriptWitnessesUTXOW", { status: 400 }),
  );
  await handler(
    makeApiRequest({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { network: 0, operation: "submit", tx },
    }),
    res,
  );
  expect(res.statusCode).toBe(422);
  expect(res.json).toHaveBeenCalledWith({
    error: "MissingScriptWitnessesUTXOW",
  });
  expect(mock).toHaveBeenCalledTimes(1);
});

it("keeps browser submission on the same origin and stops on ambiguous results", async () => {
  const tx = transaction();
  const hash = resolveTxHash(tx);
  const provider = getBrowserKoiosSubmitter(0);
  mock.mockResolvedValueOnce(Response.json(hash, { status: 202 }));
  await expect(provider.submitTx(tx)).resolves.toBe(hash);
  expect(mock).toHaveBeenCalledWith(
    "/api/koios-transaction",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ operation: "submit", network: 0, tx }),
    }),
  );
  mock.mockResolvedValueOnce(
    Response.json({ error: "MissingScriptWitnessesUTXOW" }, { status: 422 }),
  );
  await expect(provider.submitTx(tx)).rejects.toThrow(
    "MissingScriptWitnessesUTXOW",
  );
  mock.mockRejectedValueOnce(new Error("timeout"));
  await expect(provider.submitTx(tx)).rejects.toThrow(hash);
  mock.mockResolvedValueOnce(Response.json("aa".repeat(32), { status: 202 }));
  await expect(provider.submitTx(tx)).rejects.toBeInstanceOf(SubmissionUnknown);
  expect(mock).toHaveBeenCalledTimes(4);
});
