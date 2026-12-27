import { z } from "zod";
import { KoiosError, transactionHash } from "../../koios/contracts";
import type { GovernanceRequest } from "../../koios/governance";
import { normalizeProposalType } from "../../governance/koios";
import { koiosBase, koiosRows } from "./transport";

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

async function drepBatch<T extends { drep_id: string }>(
  base: string,
  ids: string[],
  endpoint: "drep_info" | "drep_metadata",
  schema: z.ZodType<T>,
) {
  const result = new Map<string, T>();
  for (let i = 0; i < ids.length; i += 25) {
    const batch = ids.slice(i, i + 25);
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
  }
  return result;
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
