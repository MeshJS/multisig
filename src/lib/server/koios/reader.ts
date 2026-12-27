import type { UTxO } from "@meshsdk/core";
import { z } from "zod";
import {
  createReader,
  isPaymentAddress,
  KoiosError,
  outputIndex,
  transactionHash,
  type Network,
  type ReadOperation,
} from "../../koios/contracts";
import { koiosBase, koiosRows, txInfoRows } from "./transport";
import { collateralOutput } from "./collateral";

const bytes = z.string().regex(/^(?:[0-9a-f]{2})+$/i);
const hash28 = z.string().regex(/^[0-9a-f]{56}$/i);
const quantity = z.string().regex(/^\d+$/);
const reference = z.object({ hash: hash28, type: z.string(), bytes });
const output = z.object({
  tx_hash: transactionHash,
  tx_index: outputIndex,
  value: quantity,
  asset_list: z.array(
    z.object({
      policy_id: hash28,
      asset_name: z.string().regex(/^(?:[0-9a-f]{2}){0,32}$/i),
      quantity,
    }),
  ),
  datum_hash: transactionHash.nullable(),
  inline_datum: z.object({ bytes }).nullable(),
  reference_script: reference.nullable(),
});
const live = output.extend({ address: z.string(), is_spent: z.literal(false) });
const historicalOutput = output.extend({
  payment_addr: z.object({ bech32: z.string() }),
});
const historical = z.object({
  tx_hash: transactionHash,
  outputs: historicalOutput.array(),
  collateral_output: collateralOutput(historicalOutput).optional(),
});

function invalid(): never {
  throw new KoiosError(502, "Invalid Koios UTxO data");
}

async function scriptRef(ref: z.infer<typeof reference>): Promise<string> {
  // Keep serialization out of ordinary requests and the browser client.
  const {
    toScriptRef,
    fromNativeScript,
    deserializeNativeScript,
    normalizePlutusScript,
  } = await import("@meshsdk/core-cst");
  try {
    const version = /^plutus(V[123])$/.exec(ref.type)?.[1];
    const script = toScriptRef(
      version === "V1" || version === "V2" || version === "V3"
        ? { code: normalizePlutusScript(ref.bytes, "DoubleCBOR"), version }
        : fromNativeScript(deserializeNativeScript(ref.bytes)),
    );
    if (script.hash() !== ref.hash) invalid();
    const cbor: unknown = script.toCbor();
    if (typeof cbor !== "string") invalid();
    return cbor;
  } catch {
    return invalid();
  }
}

async function toUTxO(
  row: z.infer<typeof output>,
  address: string,
): Promise<UTxO> {
  const amount = [
    { unit: "lovelace", quantity: row.value },
    ...row.asset_list.map((a) => ({
      unit: a.policy_id + a.asset_name,
      quantity: a.quantity,
    })),
  ];
  if (new Set(amount.map((a) => a.unit)).size !== amount.length) invalid();
  return {
    input: { txHash: row.tx_hash, outputIndex: row.tx_index },
    output: {
      address,
      amount,
      dataHash: row.datum_hash ?? undefined,
      plutusData: row.inline_datum?.bytes,
      scriptHash: row.reference_script?.hash,
      scriptRef: row.reference_script
        ? await scriptRef(row.reference_script)
        : undefined,
    },
  };
}

async function addressUTxOs(network: Network, address: string, order?: "desc") {
  const rows = await koiosRows<unknown>(koiosBase(network)!, {
    endpoint: "address_utxos",
    query: {
      order:
        order === "desc"
          ? "block_height.desc,tx_hash.asc,tx_index.asc"
          : "tx_hash.asc,tx_index.asc",
    },
    body: { _addresses: [address], _extended: true },
    // Risk reviews share and retry a failed address lookup themselves.
    retry: false,
  });
  const seen = new Set<string>();
  return Promise.all(
    rows.map(async (row) => {
      const parsed = live.safeParse(row);
      if (!parsed.success || parsed.data.address !== address) invalid();
      const ref = `${parsed.data.tx_hash}#${parsed.data.tx_index}`;
      if (seen.has(ref)) invalid();
      seen.add(ref);
      return toUTxO(parsed.data, address);
    }),
  );
}

async function fetchHistoricalOutputs(network: Network, hash: string) {
  const { rows } = await txInfoRows(koiosBase(network)!, [hash], {
    _assets: true,
    _scripts: true,
    _bytecode: true,
    _inputs: false,
  });
  if (!rows.length) return [];
  const tx = historical.safeParse(rows[0]);
  if (rows.length !== 1 || !tx.success || tx.data.tx_hash !== hash) invalid();
  // Preserve the ledger index and apply the same ref and network checks below.
  const { outputs, collateral_output } = tx.data;
  return collateral_output ? [...outputs, collateral_output] : outputs;
}

// Different inputs may reference the same transaction. Share the read only
// while pending, then build separate Mesh objects for each caller.
const pendingOutputs = new Map<
  string,
  ReturnType<typeof fetchHistoricalOutputs>
>();

// tx_info includes spent outputs. Never use this result as proof of spendability.
async function txOutputs(network: Network, hash: string) {
  const key = `${network}:${hash}`;
  let pending = pendingOutputs.get(key);
  if (!pending) {
    pending = fetchHistoricalOutputs(network, hash).finally(() => {
      pendingOutputs.delete(key);
    });
    pendingOutputs.set(key, pending);
  }
  const outputs = await pending;
  const seen = new Set<number>();
  return Promise.all(
    outputs.map(async (row) => {
      const address = row.payment_addr.bech32;
      if (
        row.tx_hash !== hash ||
        seen.has(row.tx_index) ||
        !isPaymentAddress(address, network)
      )
        invalid();
      seen.add(row.tx_index);
      return toUTxO(row, address);
    }),
  );
}

export const readKoios: ReadOperation = async (request) => {
  if (request.operation === "addressUTxOs") {
    const rows = await addressUTxOs(
      request.network,
      request.address,
      request.order,
    );
    return request.asset === undefined
      ? rows
      : rows.filter((u) =>
          u.output.amount.some((a) => a.unit === request.asset),
        );
  }
  const rows = await txOutputs(request.network, request.hash);
  return request.index === undefined
    ? rows
    : rows.filter((u) => u.input.outputIndex === request.index);
};

export function getKoiosReader(network: number) {
  return createReader(network, readKoios);
}
