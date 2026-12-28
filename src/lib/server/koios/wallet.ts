import { z } from "zod";
import {
  isPaymentAddress,
  KoiosError,
  transactionHash,
} from "../../koios/contracts";
import { assetUnit, type WalletRequest } from "../../koios/wallet";
import { koiosBase, koiosRows } from "./transport";
import { history, transactionData } from "./history";

const coins = z.string().regex(/^\d+$/);
const account = z.object({
  stake_address: z.string(),
  status: z.enum(["registered", "not registered"]),
  delegated_pool: z.string().nullable(),
  delegated_drep: z.string().nullable(),
  total_balance: coins,
  rewards: coins,
  withdrawals: coins,
  withdrawable_balance: coins.optional(),
  rewards_available: coins.optional(),
});
const hex = z.string().regex(/^[a-f\d]{56}$/);
const pool = z.object({
  pool_id_bech32: z.string(),
  pool_id_hex: hex,
  meta_url: z.string().nullable(),
  meta_hash: z.string().nullable(),
  meta_json: z
    .object({
      name: z.string().nullish(),
      ticker: z.string().nullish(),
      description: z.string().nullish(),
      homepage: z.string().nullish(),
    })
    .nullish(),
});
const extended = pool.extend({
  active_stake: coins.nullable(),
  live_stake: coins.nullable(),
  block_count: z.number().int().nonnegative().nullable(),
  live_saturation: z.number().nonnegative().nullable(),
  pledge: coins,
  margin: z.number(),
  fixed_cost: coins,
});

function single(rows: unknown[]) {
  if (!rows.length) throw new KoiosError(404);
  if (rows.length !== 1)
    throw new KoiosError(502, "Unexpected Koios record count");
  return rows[0];
}
function metadata(p: z.infer<typeof pool>) {
  return {
    pool_id: p.pool_id_bech32,
    hex: p.pool_id_hex,
    url: p.meta_url,
    hash: p.meta_hash,
    ...p.meta_json,
  };
}

export async function readWallet(r: WalletRequest) {
  const base = koiosBase(r.network)!;
  switch (r.operation) {
    case "history":
      return history(base, r.address, r.page, r.count, r.order);
    case "transaction":
    case "utxos":
      return transactionData(base, r.hash, r.operation === "transaction");
    case "account":
    case "addresses": {
      const rows = await koiosRows(base, {
        endpoint:
          r.operation === "account" ? "account_info" : "account_addresses",
        body: { _stake_addresses: [r.stake] },
        query: {},
      });
      if (r.operation === "addresses") {
        if (!rows.length) return [];
        const data = z
          .object({
            stake_address: z.literal(r.stake),
            addresses: z.array(z.string()).nullable(),
          })
          .parse(single(rows));
        return (data.addresses ?? []).map((address) => {
          if (!isPaymentAddress(address, r.network))
            throw new KoiosError(502, "Invalid account address");
          return { address };
        });
      }
      const a = account.parse(single(rows));
      if (a.stake_address !== r.stake)
        throw new KoiosError(502, "Stake account mismatch");
      const active = a.status === "registered";
      return {
        stake_address: r.stake,
        active,
        pool_id: active ? a.delegated_pool : null,
        drep_id: active ? a.delegated_drep : null,
        controlled_amount: a.total_balance,
        rewards_sum: a.rewards,
        withdrawals_sum: a.withdrawals,
        withdrawable_amount: coins.parse(
          a.withdrawable_balance ?? a.rewards_available,
        ),
      };
    }
    case "poolMetadata": {
      const p = pool.omit({ pool_id_hex: true }).parse(
        single(
          await koiosRows(base, {
            endpoint: "pool_metadata",
            query: {},
            body: { _pool_bech32_ids: [r.pool] },
          }),
        ),
      );
      if (p.pool_id_bech32 !== r.pool)
        throw new KoiosError(502, "Pool mismatch");
      return {
        pool_id: r.pool,
        url: p.meta_url,
        hash: p.meta_hash,
        ...p.meta_json,
      };
    }
    case "pools": {
      const ids = z
        .array(z.object({ pool_id_bech32: z.string() }))
        .parse(
          await koiosRows(base, {
            endpoint: "pool_list",
            query: {
              order: "pool_id_bech32.asc",
              pool_status: "eq.registered",
            },
            window: { offset: (r.page - 1) * r.count, count: r.count },
          }),
        )
        .map((p) => p.pool_id_bech32);
      const byId = new Map<string, z.infer<typeof extended>>();
      for (let i = 0; i < ids.length; i += 25) {
        const details = await koiosRows(base, {
          endpoint: "pool_info",
          query: { order: "pool_id_bech32.asc" },
          body: { _pool_bech32_ids: ids.slice(i, i + 25) },
        });
        for (const p of extended.array().parse(details)) {
          if (byId.has(p.pool_id_bech32) || !ids.includes(p.pool_id_bech32))
            throw new KoiosError(502, "Unexpected pool");
          byId.set(p.pool_id_bech32, p);
        }
      }
      return ids.map((id) => {
        const p = byId.get(id);
        if (!p) throw new KoiosError(502, "Missing pool");
        return {
          pool_id: id,
          hex: p.pool_id_hex,
          active_stake: p.active_stake,
          live_stake: p.live_stake,
          blocks_minted: p.block_count,
          live_saturation:
            p.live_saturation === null ? null : p.live_saturation / 100,
          declared_pledge: p.pledge,
          margin_cost: p.margin,
          fixed_cost: p.fixed_cost,
          metadata: p.meta_json ? metadata(p) : null,
        };
      });
    }
    case "handle": {
      const rows = await koiosRows<{ payment_address: string }>(base, {
        endpoint: "asset_addresses",
        query: {
          _asset_policy: r.unit.slice(0, 56),
          _asset_name: r.unit.slice(56),
        },
      });
      const address = rows[0]?.payment_address;
      if (!address) throw new KoiosError(404, "Handle not found");
      if (!isPaymentAddress(address, 1))
        throw new KoiosError(502, "Invalid handle address");
      return address;
    }
    case "asset": {
      const policy = r.unit.slice(0, 56),
        name = r.unit.slice(56);
      const raw = single(
        await koiosRows(base, {
          endpoint: "asset_info",
          query: {},
          body: { _asset_list: [[policy, name]] },
        }),
      );
      const a = z
        .object({
          policy_id: z.literal(policy),
          asset_name: z.literal(name),
          asset_name_ascii: z.string().nullish(),
          fingerprint: z.string(),
          minting_tx_hash: transactionHash,
          total_supply: coins,
          token_registry_metadata: z
            .object({ decimals: z.number().int().nonnegative().nullish() })
            .passthrough()
            .nullable(),
          minting_tx_metadata: z.record(z.unknown()).nullable(),
          cip68_metadata: z.record(z.unknown()).nullish(),
        })
        .parse(raw);
      const cip25 = z
        .record(z.unknown())
        .safeParse(a.minting_tx_metadata?.["721"]);
      const entries = z.record(z.unknown()).safeParse(cip25.data?.[policy]);
      const names = entries.data;
      const onchain =
        a.cip68_metadata ??
        names?.[name] ??
        names?.[
          a.asset_name_ascii ??
            new TextDecoder().decode(Buffer.from(name, "hex"))
        ] ??
        null;
      return {
        asset: r.unit,
        policy_id: policy,
        asset_name: name,
        fingerprint: a.fingerprint,
        quantity: a.total_supply,
        initial_mint_tx_hash: a.minting_tx_hash,
        metadata: a.token_registry_metadata,
        onchain_metadata: onchain,
      };
    }
  }
}

// Only a positive mint can create the proxy auth token. Order same-block
// mints by the ledger index, independent of the order returned by Koios.
export async function assetHistory(network: 0 | 1, unit: string) {
  const base = koiosBase(network)!;
  const policy = assetUnit.parse(unit).slice(0, 56),
    name = unit.slice(56).toLowerCase();
  const rows = await koiosRows(base, {
    endpoint: "asset_history",
    query: { _asset_policy: policy, _asset_name: name },
  });
  if (!rows.length) return [];
  const { minting_txs } = z
    .object({
      policy_id: z.literal(policy),
      asset_name: z.literal(name),
      minting_txs: z.array(
        z.object({
          tx_hash: transactionHash,
          block_time: z.number().int(),
          quantity: z.string().regex(/^-?\d+$/),
        }),
      ),
    })
    .parse(single(rows));
  const first = Math.min(
    ...minting_txs
      .filter((t) => BigInt(t.quantity) > 0n)
      .map((t) => t.block_time),
  );
  const tied = minting_txs.filter(
    (t) => t.block_time === first && BigInt(t.quantity) > 0n,
  );
  const indices = new Map<string, number>();
  if (tied.length > 1) {
    const { txInfoRows } = await import("./transport");
    const { rows, missing } = await txInfoRows<{
      tx_hash: string;
      tx_block_index: number;
    }>(
      base,
      tied.map((t) => t.tx_hash),
      { _inputs: false },
    );
    if (missing.length) throw new KoiosError(502, "Missing mint transaction");
    for (const t of rows)
      indices.set(t.tx_hash, z.number().int().parse(t.tx_block_index));
  }
  return minting_txs
    .filter((t) => BigInt(t.quantity) !== 0n)
    .sort(
      (a, b) =>
        a.block_time - b.block_time ||
        (indices.get(a.tx_hash) ?? 0) - (indices.get(b.tx_hash) ?? 0),
    )
    .map((t) => ({
      tx_hash: t.tx_hash,
      action: BigInt(t.quantity) > 0n ? "minted" : "burned",
    }));
}
