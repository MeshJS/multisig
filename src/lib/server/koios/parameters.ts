import { z } from "zod";
import { type Network, KoiosError } from "../../koios/contracts";
import { models, snapshot, type Snapshot } from "../../koios/transactions";
import { koiosBase, koiosRows, transactionRequest } from "./transport";

const cached = new Map<Network, Snapshot>();
const pending = new Map<Network, Promise<Snapshot>>();
const epochNumber = z.number().int().safe().nonnegative();
const coins = z.string().regex(/^\d+$/).transform(Number);
const units = epochNumber.transform(String);

async function load(network: Network): Promise<Snapshot> {
  const base = koiosBase(network)!;
  const [tip] = await koiosRows<{ epoch_no: number }>(base, {
    endpoint: "tip",
    query: {},
  });
  const epoch = epochNumber.parse(tip?.epoch_no);
  const existing = cached.get(network);
  if (existing?.protocol.epoch === epoch) return existing;
  const [rows, response] = await Promise.all([
    koiosRows<Record<string, unknown>>(base, {
      endpoint: "epoch_params",
      query: { _epoch_no: String(epoch) },
    }),
    transactionRequest(network, { endpoint: "cli_protocol_params" }),
  ]);
  const p = rows[0];
  if (!p || rows.length !== 1 || p.epoch_no !== epoch)
    throw new KoiosError(502, "Koios epoch mismatch");
  const cli = z.object({ costModels: models }).parse(JSON.parse(response.text));
  const result = snapshot.parse({
    models: p.cost_models,
    protocol: {
      epoch,
      minFeeA: p.min_fee_a,
      minFeeB: p.min_fee_b,
      maxBlockSize: p.max_block_size,
      maxTxSize: p.max_tx_size,
      maxBlockHeaderSize: p.max_bh_size,
      keyDeposit: coins.parse(p.key_deposit),
      poolDeposit: coins.parse(p.pool_deposit),
      decentralisation: p.decentralisation,
      minPoolCost: p.min_pool_cost,
      priceMem: p.price_mem,
      priceStep: p.price_step,
      maxTxExMem: units.parse(p.max_tx_ex_mem),
      maxTxExSteps: units.parse(p.max_tx_ex_steps),
      maxBlockExMem: units.parse(p.max_block_ex_mem),
      maxBlockExSteps: units.parse(p.max_block_ex_steps),
      maxValSize: p.max_val_size,
      collateralPercent: p.collateral_percent,
      maxCollateralInputs: p.max_collateral_inputs,
      coinsPerUtxoSize: coins.parse(p.coins_per_utxo_size),
      minFeeRefScriptCostPerByte: p.min_fee_ref_script_cost_per_byte,
    },
  });
  if (JSON.stringify(result.models) !== JSON.stringify(cli.costModels))
    throw new KoiosError(
      502,
      "Koios and CLI cost models disagree. Rebuild after the epoch transition.",
    );
  cached.set(network, result);
  return result;
}

// A new tip check on every completed read. Never serve a stale epoch on failure.
export async function parameters(network: Network) {
  let request = pending.get(network);
  if (!request) {
    request = load(network).finally(() => pending.delete(network));
    pending.set(network, request);
  }
  return structuredClone(await request);
}
