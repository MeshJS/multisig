import { z } from "zod";
import {
  KoiosError,
  transactionHash,
  type Network,
} from "../../koios/contracts";
import { koiosBase, koiosRows, txInfoRows } from "./transport";
import { readGovernance } from "./governance";

const vote = z.object({
  block_time: z.number().int().nonnegative(),
  vote: z.enum(["Yes", "No", "Abstain"]),
  vote_tx_hash: transactionHash.nullish(),
  meta_url: z.string().nullish(),
  meta_hash: z.string().nullish(),
});
const proposalVote = vote.extend({
  voter_role: z.string().min(1),
  voter_id: z.string().min(1),
});
const drepVote = vote.extend({
  vote_tx_hash: transactionHash,
  proposal_tx_hash: transactionHash,
  proposal_index: z.number().int().nonnegative(),
  proposal_id: z.string(),
});

// proposal_votes can already be reduced to one row per voter, with no tx hash.
// Only repeated votes by the same credential at the same time need a ledger join.
async function inLedgerOrder<T extends z.infer<typeof vote>>(
  base: string,
  rows: T[],
  identity: (row: T) => string,
) {
  const seen = new Map<string, T>();
  const ties = new Set<string>();
  for (const row of rows) {
    const key = identity(row) + ":" + row.block_time;
    const prev = seen.get(key);
    seen.set(key, row);
    if (!prev) continue;
    if (
      !prev.vote_tx_hash ||
      !row.vote_tx_hash ||
      prev.vote_tx_hash === row.vote_tx_hash
    ) {
      if (prev.vote !== row.vote)
        throw new KoiosError(502, "Ambiguous vote order");
      continue;
    }
    ties.add(prev.vote_tx_hash);
    ties.add(row.vote_tx_hash);
  }
  const indices = new Map<string, number>();
  const hashes = [...ties];
  for (let i = 0; i < hashes.length; i += 25) {
    const details = await txInfoRows<{
      tx_hash: string;
      tx_block_index: number;
    }>(base, hashes.slice(i, i + 25), { _inputs: false });
    if (details.missing.length) throw new KoiosError(502, "Missing vote index");
    for (const row of details.rows)
      indices.set(
        row.tx_hash,
        z.number().int().nonnegative().parse(row.tx_block_index),
      );
  }
  return rows.sort(
    (a, b) =>
      a.block_time - b.block_time ||
      (indices.get(a.vote_tx_hash ?? "") ?? 0) -
        (indices.get(b.vote_tx_hash ?? "") ?? 0),
  );
}

export async function proposalVotes(
  network: Network,
  hash: string,
  index: number,
) {
  const base = koiosBase(network)!;
  const action = await readGovernance({
    network,
    operation: "proposal",
    hash,
    index,
  });
  if (!action || !("id" in action)) throw new KoiosError(502);
  const rows = proposalVote
    .array()
    .parse(
      await koiosRows(base, {
        endpoint: "proposal_votes",
        query: {
          _proposal_id: action.id,
          order: "block_time.asc,voter_role.asc,voter_id.asc",
        },
      }),
    );
  return inLedgerOrder(base, rows, (r) => r.voter_role + ":" + r.voter_id);
}

export async function drepVotes(network: Network, drep: string) {
  const base = koiosBase(network)!;
  const rows = drepVote
    .array()
    .parse(
      await koiosRows(base, {
        endpoint: "drep_votes",
        query: {
          _drep_id: drep,
          order: "block_time.asc,vote_tx_hash.asc,proposal_id.asc",
        },
      }),
    );
  const ordered = await inLedgerOrder(base, rows, (r) => r.proposal_id);
  return ordered.map((r) => ({
    ...r,
    tx_hash: r.vote_tx_hash,
    cert_index: r.proposal_index,
    proposal_cert_index: r.proposal_index,
    vote: r.vote.toLowerCase(),
  }));
}
