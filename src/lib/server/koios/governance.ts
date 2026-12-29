import { z } from "zod";
import { KoiosError, transactionHash } from "../../koios/contracts";
import type { GovernanceRequest } from "../../koios/governance";
import { normalizeProposalType } from "../../governance/koios";
import { koiosBase, koiosRows } from "./transport";
import { mapWithConcurrency } from "../../../utils/concurrency";

const integer = z.number().int().nonnegative().safe();
const coins = z.string().regex(/^\d+$/);
const hex = z.string().regex(/^[0-9a-f]{56}$/);
const info = z.object({
  drep_id: z.string(),
  hex,
  has_script: z.boolean(),
  drep_status: z.enum(["registered", "not_registered", "deregistered"]),
  active: z.boolean(),
  expires_epoch_no: integer.nullable(),
  amount: coins.nullable(),
  deposit: coins.nullish(),
  meta_url: z.string().nullish(),
  meta_hash: z.string().nullish(),
});
const metadata = z.object({
  drep_id: z.string(),
  hex,
  meta_url: z.string().nullable(),
  meta_hash: z.string().nullable(),
  meta_json: z.unknown(),
  bytes: z.string().nullish(),
});
const proposal = z.object({
  proposal_id: z.string().regex(/^gov_action1[a-z0-9]+$/),
  proposal_tx_hash: transactionHash,
  proposal_index: integer,
  proposal_type: z.string().min(1),
  deposit: coins,
  return_address: z.string(),
  proposed_epoch: integer,
  expiration: integer.nullable(),
  ratified_epoch: integer.nullable(),
  expired_epoch: integer.nullable(),
  enacted_epoch: integer.nullable(),
  dropped_epoch: integer.nullable(),
  proposal_description: z.record(z.unknown()).nullish(),
  meta_url: z.string().nullish(),
  meta_hash: z.string().nullish(),
  meta_json: z.unknown(),
  withdrawal: z
    .array(z.object({ stake_address: z.string(), amount: coins }))
    .nullish(),
  param_proposal: z.record(z.unknown()).nullish(),
});

function one<T>(rows: T[]): T {
  if (!rows.length) throw new KoiosError(404);
  if (rows.length !== 1)
    throw new KoiosError(502, "Unexpected governance record count");
  return rows[0]!;
}

function mapProposal(p: z.infer<typeof proposal>) {
  const ref = {
    tx_hash: p.proposal_tx_hash,
    cert_index: p.proposal_index,
    governance_type: normalizeProposalType(p.proposal_type)!,
  };
  return {
    ...ref,
    id: p.proposal_id,
    deposit: p.deposit,
    return_address: p.return_address,
    proposed_epoch: p.proposed_epoch,
    expiration: p.expiration,
    ratified_epoch: p.ratified_epoch,
    expired_epoch: p.expired_epoch,
    enacted_epoch: p.enacted_epoch,
    dropped_epoch: p.dropped_epoch,
    governance_description: p.proposal_description ?? { tag: p.proposal_type },
    parameters: p.param_proposal ?? null,
    withdrawals: p.withdrawal ?? [],
    metadata: {
      ...ref,
      url: p.meta_url ?? "",
      hash: p.meta_hash ?? "",
      json_metadata: p.meta_json ?? null,
      bytes: "",
    },
  };
}

function mapDrep(d: z.infer<typeof info>) {
  return {
    drep_id: d.drep_id,
    hex: d.hex,
    has_script: d.has_script,
    amount: d.amount ?? "0",
    deposit: d.deposit ?? null,
    url: d.meta_url ?? null,
    hash: d.meta_hash ?? null,
    // Wallet and v1 callers have always used active to decide registration.
    active: d.drep_status === "registered",
    drep_status: d.drep_status,
    is_active: d.active,
    expires_epoch_no: d.expires_epoch_no,
    active_epoch: null,
  };
}
function mapMetadata(d: z.infer<typeof metadata>) {
  if (!d.meta_json && !d.meta_url) return null;
  return {
    drep_id: d.drep_id,
    hex: d.hex,
    url: d.meta_url ?? "",
    hash: d.meta_hash ?? "",
    json_metadata: d.meta_json ?? null,
    bytes: d.bytes ?? "",
  };
}

// Keep the JSON body under Koios' 5 KiB request limit.
const INFO_BATCH_SIZE = 75;

async function drepBatch<T extends { drep_id: string }>(
  base: string,
  ids: string[],
  endpoint: "drep_info" | "drep_metadata",
  schema: z.ZodType<T>,
  concurrency = 1,
) {
  const result = new Map<string, T>();
  const size = endpoint === "drep_info" ? INFO_BATCH_SIZE : 25;
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += size)
    batches.push(ids.slice(i, i + size));
  await mapWithConcurrency(batches, concurrency, async (batch) => {
    const rows = await koiosRows(base, {
      endpoint,
      body: { _drep_ids: batch },
      query: {},
    });
    for (const row of schema.array().parse(rows)) {
      if (!batch.includes(row.drep_id) || result.has(row.drep_id))
        throw new KoiosError(502, "Unexpected DRep");
      result.set(row.drep_id, row);
    }
  });
  return result;
}

async function loadDirectory(base: string) {
  // drep_list only knows registration. Resolve voting activity before paging.
  const list = z.array(z.object({ drep_id: z.string() })).parse(
    await koiosRows(base, {
      endpoint: "drep_list",
      query: { registered: "eq.true", select: "drep_id", order: "drep_id.asc" },
    }),
  );
  const ids = list.map((row) => row.drep_id);
  if (new Set(ids).size !== ids.length)
    throw new KoiosError(502, "Duplicate DRep in directory");

  // Leave capacity in the shared Koios transport for other wallet reads.
  const details = await drepBatch(base, ids, "drep_info", info, 4);
  const records: ReturnType<typeof mapDrep>[] = [];
  let active = 0;
  let total = 0n;
  // Use list order even when the detail requests complete out of order.
  for (const id of ids) {
    const row = details.get(id);
    if (!row) throw new KoiosError(502, "Missing DRep profile");
    if (row.drep_status !== "registered") continue;
    records.push(mapDrep(row));
    if (row.active) active++;
    total += BigInt(row.amount ?? "0");
  }
  const all = records.length;
  return {
    records,
    counts: { all, active, inactive: all - active },
    totalLovelace: total.toString(),
  };
}

// Share a single refresh across pages, filters and concurrent requests per network.
const directories = new Map<string, {
  expires: number;
  data: ReturnType<typeof loadDirectory>;
}>();
function getDirectory(base: string) {
  const existing = directories.get(base);
  if (existing && existing.expires > Date.now()) return existing.data;
  const entry = { expires: Infinity, data: loadDirectory(base) };
  directories.set(base, entry);
  void entry.data.then(
    () => { entry.expires = Date.now() + 5 * 60_000; },
    () => directories.delete(base),
  );
  return entry.data;
}

export async function readGovernance(r: GovernanceRequest) {
  const base = koiosBase(r.network)!;
  const window =
    "page" in r
      ? { offset: (r.page - 1) * r.count, count: r.count }
      : undefined;
  switch (r.operation) {
    case "epoch": {
      const tip = one(
        await koiosRows(base, {
          endpoint: "tip",
          query: { select: "epoch_no" },
        }),
      );
      const epoch = z.object({ epoch_no: integer }).parse(tip).epoch_no;
      const current = one(
        await koiosRows(base, {
          endpoint: "epoch_info",
          query: { _epoch_no: String(epoch), select: "epoch_no,end_time" },
        }),
      );
      const { end_time } = z
        .object({ epoch_no: z.literal(epoch), end_time: integer })
        .parse(current);
      return { epoch, end_time };
    }
    case "proposal":
    case "proposals": {
      const query: Record<string, string> =
        r.operation === "proposal"
          ? {
              proposal_tx_hash: "eq." + r.hash,
              proposal_index: "eq." + r.index,
            }
          : {
              order: ["block_time", "proposal_tx_hash", "proposal_index"]
                .map((k) => k + "." + r.order)
                .join(","),
            };
      const rows = proposal
        .array()
        .parse(
          await koiosRows(base, { endpoint: "proposal_list", query, window }),
        );
      if (r.operation === "proposals") return rows.map(mapProposal);
      const p = one(rows);
      if (p.proposal_tx_hash !== r.hash || p.proposal_index !== r.index)
        throw new KoiosError(502, "Proposal mismatch");
      return mapProposal(p);
    }
    case "drep": {
      const data = await drepBatch(base, [r.drep], "drep_info", info);
      return mapDrep(one([...data.values()]));
    }
    case "drepMetadata": {
      const data = await drepBatch(base, [r.drep], "drep_metadata", metadata);
      return mapMetadata(one([...data.values()]));
    }
    case "drepDirectory": {
      const { records, counts, totalLovelace } = await getDirectory(base);
      const matching = records.filter(
        (row) => r.filter === "all" || row.is_active === (r.filter === "active"),
      );
      if (r.order === "desc") matching.reverse();
      const offset = (r.page - 1) * r.count;
      const page = matching.slice(offset, offset + r.count);
      const profiles = await drepBatch(
        base, page.map((row) => row.drep_id), "drep_metadata", metadata,
      ).catch(() => null);
      return {
        counts,
        totalLovelace,
        profiles: page.map((details) => {
          const meta = profiles?.get(details.drep_id);
          return { details, metadata: meta ? mapMetadata(meta) : null };
        }),
      };
    }
    case "dreps": {
      const list = z
        .array(
          z.object({
            drep_id: z.string(),
            hex,
            has_script: z.boolean(),
            registered: z.boolean(),
          }),
        )
        .parse(
          await koiosRows(base, {
            endpoint: "drep_list",
            query: { order: "drep_id." + r.order },
            window,
          }),
        );
      const ids = list.map((d) => d.drep_id);
      const [details, profiles] = await Promise.all([
        drepBatch(base, ids, "drep_info", info),
        r.metadata
          ? drepBatch(base, ids, "drep_metadata", metadata).catch(() => null)
          : null,
      ]);
      return list.map((d) => {
        const entry = details.get(d.drep_id);
        if (!entry) throw new KoiosError(502, "Missing DRep profile");
        const record = mapDrep(entry);
        const meta = profiles?.get(d.drep_id);
        return r.metadata
          ? { details: record, metadata: meta ? mapMetadata(meta) : null }
          : record;
      });
    }
    case "drepVotes":
      return (await import("./votes")).drepVotes(r.network, r.drep);
    case "drepUpdates": {
      const rows = await koiosRows(base, {
        endpoint: "drep_updates",
        query: {
          _drep_id: r.drep,
          order:
            "block_time." +
            r.order +
            ",update_tx_hash." +
            r.order +
            ",cert_index." +
            r.order,
        },
        window,
      });
      return z
        .array(
          z.object({
            update_tx_hash: transactionHash,
            cert_index: integer,
            action: z.string(),
          }),
        )
        .parse(rows)
        .map(({ update_tx_hash, ...data }) => ({
          ...data,
          tx_hash: update_tx_hash,
        }));
    }
    case "drepDelegators": {
      const rows = await koiosRows(base, {
        endpoint: "drep_delegators",
        query: { _drep_id: r.drep, order: "stake_address." + r.order },
        window,
      });
      return z
        .array(z.object({ stake_address: z.string(), amount: coins }))
        .parse(rows)
        .map((d) => ({ address: d.stake_address, amount: d.amount }));
    }
  }
}
