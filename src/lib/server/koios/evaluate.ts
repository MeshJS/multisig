import type { UTxO } from "@meshsdk/core";
import {
  deserializeScriptRef,
  deserializeTx,
  fromTxUnspentOutput,
  TransactionInput,
  TransactionUnspentOutput,
} from "@meshsdk/core-cst";
import { csl } from "@meshsdk/core-csl";
import { z } from "zod";
import {
  isPaymentAddress,
  KoiosError,
  type Network,
} from "../../koios/contracts";
import { actions, evaluation } from "../../koios/transactions";
import { transactionRequest } from "./transport";

const purposes = [
  "SPEND",
  "MINT",
  "CERT",
  "REWARD",
  "VOTE",
  "PROPOSE",
] as const;
const resultSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.literal("evaluate"),
  error: z.never().optional(),
  result: z.array(
    z.object({
      validator: z.object({
        purpose: z.enum([
          "spend",
          "mint",
          "publish",
          "withdraw",
          "vote",
          "propose",
        ]),
        index: z.number(),
      }),
      budget: z.object({ memory: z.number(), cpu: z.number() }),
    }),
  ),
});

function parentOutputs(hex: string) {
  const parent = deserializeTx(hex);
  if (!parent.isValid()) throw new Error("Invalid parent transaction");
  return parent
    .body()
    .outputs()
    .map((output, index) =>
      fromTxUnspentOutput(
        new TransactionUnspentOutput(
          new TransactionInput(parent.getId(), BigInt(index)),
          output,
        ),
      ),
    );
}

function script(output: UTxO["output"]) {
  if (!output.scriptRef) {
    if (output.scriptHash) throw new Error("Missing reference script bytes");
    return undefined;
  }
  const ref = deserializeScriptRef(output.scriptRef);
  if (output.scriptHash && output.scriptHash !== ref.hash())
    throw new Error("Reference script hash mismatch");
  const plutus = ref.asPlutusV1() ?? ref.asPlutusV2() ?? ref.asPlutusV3();
  if (!plutus)
    throw new Error("Unsupported native reference script in additional input");
  const cbor: unknown = plutus.rawBytes();
  if (typeof cbor !== "string")
    throw new Error("Invalid reference script bytes");
  return { language: "plutus:v" + ref.language(), cbor };
}

function ogmiosOutput({ input, output }: UTxO, network: Network) {
  if (!isPaymentAddress(output.address, network))
    throw new Error("Additional input network mismatch");
  // Neither level of the asset dictionary should inherit properties.
  type Tokens = Record<string, bigint>;
  const value = Object.create(null) as Record<string, Tokens>;
  for (const { unit, quantity } of output.amount) {
    const [policy, name] =
      unit === "lovelace"
        ? (["ada", "lovelace"] as const)
        : ([unit.slice(0, 56), unit.slice(56)] as const);
    const tokens = (value[policy] ??= Object.create(null) as Tokens);
    if (tokens[name] !== undefined || BigInt(quantity) > 18446744073709551615n)
      throw new Error("Invalid additional input value");
    tokens[name] = BigInt(quantity);
  }
  if (!value.ada?.lovelace) throw new Error("Missing additional lovelace");
  if (
    output.plutusData &&
    output.dataHash &&
    csl
      .hash_plutus_data(csl.PlutusData.from_hex(output.plutusData))
      .to_hex() !== output.dataHash
  )
    throw new Error("Inline datum hash mismatch");
  return {
    transaction: { id: input.txHash },
    index: input.outputIndex,
    address: output.address,
    value,
    datum: output.plutusData,
    datumHash: output.plutusData ? undefined : output.dataHash,
    script: script(output),
  };
}

// Only validated unsigned integer quantities can become unquoted JSON numbers.
function encode(value: unknown) {
  return JSON.stringify(value, (_, v: unknown): unknown =>
    typeof v === "bigint" ? "@quantity:" + String(v) : v,
  ).replace(/"@quantity:(\d+)"/g, "$1");
}

export async function evaluate(
  network: Network,
  tx: string,
  utxos: UTxO[] = [],
  txs: string[] = [],
) {
  const request = evaluation.parse({
    operation: "evaluate",
    network,
    tx,
    utxos,
    txs,
  });
  const redeemers = csl.Transaction.from_hex(tx).witness_set().redeemers();
  const expected = new Set<string>();
  for (let i = 0; i < (redeemers?.len() ?? 0); i++) {
    const redeemer = redeemers!.get(i);
    expected.add(
      purposes[redeemer.tag().kind()] + ":" + redeemer.index().to_str(),
    );
  }
  if (!expected.size || expected.size !== redeemers?.len())
    throw new Error("Invalid or missing redeemers");
  const inputs = new Map<string, ReturnType<typeof ogmiosOutput>>();
  for (const u of [...request.utxos, ...request.txs.flatMap(parentOutputs)]) {
    const key = u.input.txHash + "#" + u.input.outputIndex;
    const output = ogmiosOutput(u, network);
    if (inputs.has(key) && encode(inputs.get(key)) !== encode(output))
      throw new Error("Conflicting additional inputs");
    inputs.set(key, output);
  }
  const json = encode({
    jsonrpc: "2.0",
    id: "evaluate",
    method: "evaluateTransaction",
    params: { transaction: { cbor: tx }, additionalUtxo: [...inputs.values()] },
  });
  const { text } = await transactionRequest(network, {
    endpoint: "ogmios",
    json,
  });
  const response = resultSchema.safeParse(JSON.parse(text));
  if (!response.success)
    throw new KoiosError(
      502,
      "Ogmios rejected evaluation or returned invalid budgets",
    );
  const result = actions.parse(
    response.data.result.map(({ validator, budget }) => ({
      tag:
        validator.purpose === "publish"
          ? "CERT"
          : validator.purpose === "withdraw"
            ? "REWARD"
            : validator.purpose.toUpperCase(),
      index: validator.index,
      budget: { mem: budget.memory, steps: budget.cpu },
    })),
  );
  for (const action of result) {
    if (!expected.delete(action.tag + ":" + action.index))
      throw new Error("Unexpected or duplicate evaluation budget");
  }
  if (expected.size) throw new Error("Missing evaluation budget");
  return result;
}
