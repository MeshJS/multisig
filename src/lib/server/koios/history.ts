import { z } from "zod";
import type { TxFlowData } from "@/types/chain";
import {
  KoiosError,
  transactionHash,
  outputIndex,
} from "../../koios/contracts";
import { koiosBase, koiosRows, txInfoRows } from "./transport";
import { collateralOutput } from "./collateral";
import { mapWithConcurrency } from "../../../utils/concurrency";

const index = z.number().int().nonnegative().safe();
const coins = z.string().regex(/^\d+$/);
const ref = z.object({
  tx_hash: transactionHash,
  tx_index: outputIndex,
  payment_addr: z.object({ bech32: z.string().min(1) }),
  value: coins,
  asset_list: z.array(
    z.object({
      policy_id: z.string().regex(/^[a-f\d]{56}$/i),
      asset_name: z.string().regex(/^(?:[a-f\d]{2}){0,32}$/i),
      quantity: coins,
    }),
  ),
  datum_hash: transactionHash.nullable(),
  inline_datum: z.object({ bytes: z.string() }).nullable(),
  reference_script: z.object({ hash: z.string() }).nullable(),
});
const tx = z.object({
  tx_hash: transactionHash,
  block_height: index,
  tx_block_index: index,
  tx_timestamp: index,
  inputs: ref.array(),
  outputs: ref.array(),
  collateral_inputs: ref.array(),
  reference_inputs: ref.array(),
  collateral_output: collateralOutput(ref),
});
const detail = tx.extend({
  fee: coins,
  deposit: z.string().regex(/^-?\d+$/),
  valid_contract: z.boolean().nullish(),
  withdrawals: z.array(z.object({ stake_addr: z.string(), amount: coins })),
  certificates: z.array(
    z.object({
      type: z.string(),
      index: index.nullable(),
      info: z.record(z.unknown()).nullable(),
    }),
  ),
  assets_minted: z.array(z.unknown()),
  plutus_contracts: z.array(z.unknown()),
});
type Tx = z.infer<typeof tx>;
function output(r: z.infer<typeof ref>) {
  return {
    address: r.payment_addr.bech32,
    tx_hash: r.tx_hash,
    output_index: r.tx_index,
    data_hash: r.datum_hash,
    inline_datum: r.inline_datum?.bytes ?? null,
    reference_script_hash: r.reference_script?.hash ?? null,
    amount: [
      { unit: "lovelace", quantity: r.value },
      ...r.asset_list.map((a) => ({
        unit: a.policy_id + a.asset_name,
        quantity: a.quantity,
      })),
    ],
  };
}

export function txUtxos(t: Tx) {
  const inputs = (rows: Tx["inputs"], collateral = false, reference = false) =>
    rows.map((r) => ({ ...output(r), collateral, reference }));
  return {
    hash: t.tx_hash,
    inputs: [
      ...inputs(t.inputs),
      ...inputs(t.collateral_inputs, true),
      ...inputs(t.reference_inputs, false, true),
    ],
    outputs: [
      ...t.outputs.map((r) => ({ ...output(r), collateral: false })),
      ...(t.collateral_output
        ? [{ ...output(t.collateral_output), collateral: true }]
        : []),
    ],
  };
}

export async function scriptValidity(base: string, t: z.infer<typeof detail>, requireEvidence = false) {
  if (typeof t.valid_contract === "boolean") return t.valid_contract;
  if (
    !requireEvidence &&
    !t.plutus_contracts.length &&
    !t.collateral_inputs.length &&
    !t.collateral_output
  )
    return true;
  const rows = await koiosRows<{
    tx_hash: string;
    cbor: string;
    valid_contract?: boolean;
  }>(base, {
    endpoint: "tx_cbor",
    query: {},
    body: { _tx_hashes: [t.tx_hash] },
  });
  const row = rows[0];
  if (rows.length !== 1 || row?.tx_hash !== t.tx_hash || !row.cbor)
    throw new KoiosError(502, "Missing transaction validity");
  return verifiedCborValidity(row);
}

export async function verifiedCborValidity(row: {
  tx_hash: string;
  cbor: string;
  valid_contract?: boolean;
}) {
  const [{ resolveTxHash }, { csl }] = await Promise.all([
    import("@meshsdk/core-cst"),
    import("@meshsdk/core-csl"),
  ]);
  const valid = csl.Transaction.from_hex(row.cbor).is_valid();
  if (
    resolveTxHash(row.cbor) !== row.tx_hash ||
    (row.valid_contract != null && row.valid_contract !== valid)
  )
    throw new KoiosError(502, "Conflicting transaction validity");
  return valid;
}
const flags = { _inputs: true, _assets: true, _scripts: true, _bytecode: true };
// Acceptance checks must prove validity even for a funding transaction with
// no redeemers. An empty index result is the only reason to keep polling.
export async function confirmedPreprodTransaction(hash: string) {
  const base = koiosBase(0)!;
  const { rows } = await txInfoRows(base, [transactionHash.parse(hash)], {
    ...flags,
    _withdrawals: true,
    _certs: true,
  });
  if (!rows.length) return undefined;
  const t = detail.extend({ block_hash: transactionHash }).parse(rows[0]);
  if (!(await scriptValidity(base, t, true)))
    throw new KoiosError(502, "Confirmed transaction failed script validation");
  const { inputs, outputs } = txUtxos(t);
  return {
    block: t.block_hash,
    fees: t.fee,
    valid_contract: true,
    inputs: inputs.filter((i) => !i.collateral && !i.reference),
    outputs: outputs.filter((o) => !o.collateral),
  };
}

export async function transactionData(
  base: string,
  hash: string,
  full: boolean,
) {
  const { rows } = await txInfoRows(base, [hash], {
    ...flags,
    _withdrawals: full,
    _certs: full,
    _governance: full,
    _metadata: full,
  });
  if (!rows.length) throw new KoiosError(404);
  if (!full) return txUtxos(tx.parse(rows[0]));
  const t = detail.parse(rows[0]);
  const valid = await scriptValidity(base, t);
  const certs = valid ? t.certificates : [];
  const withdrawals = valid
    ? t.withdrawals.map((w) => ({ address: w.stake_addr, amount: w.amount }))
    : [];
  const delegations = certs.flatMap((c, i) =>
    c.type === "delegation"
      ? [
          {
            index: i,
            cert_index: c.index ?? i,
            address: z.string().parse(c.info?.stake_address),
            pool_id: z.string().parse(c.info?.pool),
          },
        ]
      : [],
  );
  const stakes = certs.flatMap((c, i) =>
    [
      "stake_registration",
      "stake_deregistration",
      "stake_deregistraion",
    ].includes(c.type)
      ? [
          {
            cert_index: c.index ?? i,
            address: z.string().parse(c.info?.stake_address),
            registration: c.type === "stake_registration",
          },
        ]
      : [],
  );
  const poolUpdates = certs
    .filter((c) => c.type === "pool_update")
    .map((c) => c.info);
  return {
    utxos: txUtxos(t),
    withdrawals,
    delegations,
    stakes,
    poolUpdates,
    info: {
      hash,
      block_height: t.block_height,
      block_time: t.tx_timestamp,
      fees: t.fee,
      deposit: valid ? t.deposit : "0",
      valid_contract: valid,
      withdrawal_count: withdrawals.length,
      delegation_count: delegations.length,
      stake_cert_count: stakes.length,
      pool_update_count: poolUpdates.length,
      pool_retire_count: certs.filter((c) => c.type === "pool_retire").length,
      asset_mint_or_burn_count: valid ? t.assets_minted.length : 0,
      redeemer_count: t.plutus_contracts.length,
    },
  } satisfies TxFlowData;
}

// tx_info hashes per request, and how many of those requests one history page
// may have in flight. The transport allows 8 per instance, so one history
// page leaves half for other wallet reads, as the DRep directory does.
const DETAIL_BATCH_SIZE = 25;
const DETAIL_CONCURRENCY = 4;

const listedTransaction = z.object({
  tx_hash: transactionHash,
  block_height: index,
  block_time: index,
});
type ListedTransaction = z.infer<typeof listedTransaction>;

// address_txs omits the transaction index. Include complete boundary blocks
// before slicing, so same-block transactions stay in ledger order across pages.
export async function history(
  base: string,
  address: string,
  page: number,
  count: number,
  order: "asc" | "desc",
) {
  const offset = (page - 1) * count;
  const body = { _addresses: [address] };
  const query = { order: "block_height." + order + ",tx_hash.asc" };
  const rows = await koiosRows<ListedTransaction>(base, {
    endpoint: "address_txs",
    body,
    query,
    window: {
      offset: Math.max(0, offset - 1),
      count: count + (offset ? 2 : 1),
    },
  });
  const start = offset ? 1 : 0;
  const selected = rows.slice(start, start + count);
  if (!selected.length) return [];
  let skip = 0;
  const first = selected[0]!.block_height,
    last = selected.at(-1)!.block_height;
  // Which boundary blocks to complete depends only on the listing, so both
  // block reads start together; the splices below still run first, then last.
  const boundaries = [...new Set([first, last])].filter(
    (height) =>
      (offset && height === rows[0]?.block_height && height === first) ||
      (height === last && height === rows[start + count]?.block_height),
  );
  const blocks = await Promise.all(
    boundaries.map((height) =>
      koiosRows<ListedTransaction>(base, {
        endpoint: "address_txs",
        body,
        query: { ...query, block_height: "eq." + index.parse(height) },
      }),
    ),
  );
  boundaries.forEach((height, i) => {
    const block = blocks[i]!;
    const at = selected.findIndex((r) => r.block_height === height);
    const before = block.findIndex((r) => r.tx_hash === selected[at]?.tx_hash);
    if (before < 0) throw new KoiosError(502, "History changed while paging");
    if (height === first) skip = before;
    selected.splice(
      at,
      selected.filter((r) => r.block_height === height).length,
      ...block,
    );
  });
  const batches: ListedTransaction[][] = [];
  for (let i = 0; i < selected.length; i += DETAIL_BATCH_SIZE)
    batches.push(
      listedTransaction.array().parse(selected.slice(i, i + DETAIL_BATCH_SIZE)),
    );
  // A 100-row page is four tx_info reads. They are independent, so run them
  // together instead of one after another; results keep listing order, which
  // the stable sort below relies on for transactions without a known index.
  const detailed = await mapWithConcurrency(
    batches,
    DETAIL_CONCURRENCY,
    async (batch) => {
      const hashes = batch.map((r) => r.tx_hash);
      // The address listing is authoritative. Only the optional history details
      // may degrade to empty inputs and outputs, never direct transaction reads.
      const { rows } = await txInfoRows<{
        tx_hash: string;
        tx_block_index?: number;
      }>(base, hashes, flags).catch((error: unknown) => {
        if (!(error instanceof KoiosError)) throw error;
        return { rows: [] };
      });
      const byHash = new Map(rows.map((r) => [r.tx_hash.toLowerCase(), r]));
      return batch.map((listed) => {
        const raw = byHash.get(listed.tx_hash);
        const parsed = tx.safeParse(raw);
        // Keep a known index even when the UTxOs are malformed. Unknown
        // indexes sort together in the stable hash order from address_txs.
        const tx_index = index.safeParse(raw?.tx_block_index).data ?? -1;
        return {
          tx: { ...listed, tx_index },
          utxos: parsed.success
            ? txUtxos(parsed.data)
            : { hash: listed.tx_hash, inputs: [], outputs: [] },
        };
      });
    },
  );
  const transactions = detailed.flat();
  return transactions
    .sort(
      (a, b) =>
        (order === "asc" ? 1 : -1) *
        (a.tx.block_height - b.tx.block_height ||
          a.tx.tx_index - b.tx.tx_index),
    )
    .slice(skip, skip + count);
}
