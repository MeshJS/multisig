import type { NextApiRequest, NextApiResponse } from "next";
import { applyRateLimit } from "@/lib/security/requestGuards";
import { koiosBase, txInfoRows } from "@/lib/server/koios/transport";
import {
  PROPOSAL_TITLES_MISS_MAX_AGE_MS,
  fetchProposalTitleRows,
  normalizeVote,
  type KoiosProposalTitleRow,
} from "@/lib/governance/koios";
import type {
  TxGovernanceItem,
  TxGovernanceResponse,
} from "@/types/governance";

/**
 * Governance activity (votes + governance certificates) per transaction,
 * from Koios `tx_info`. The token-flow timeline joins this against its tx
 * hashes, including votes from credentials that have since retired.
 * The timeline already displays stake and pool certificates separately.
 */

const TX_HASH_RE = /^[0-9a-f]{64}$/i;
const MAX_TX_HASHES = 500;
/**
 * Koios tx_info hashes per call. The public tier 413s on POST bodies over
 * ~5KB (measured 2026-08-13: 71 hashes passed, 75 failed) — 50 hashes is
 * ~3.5KB, a comfortable margin.
 */
const CHUNK_SIZE = 50;

const GOVERNANCE_CERT_TYPES = new Set([
  "drep_registration",
  "drep_retire",
  "drep_deregistration", // defensive alias; drep_retire is the observed string
  "drep_update",
  "vote_delegation",
  "stake_vote_delegation",
  "vote_reg_delegation",
  "stake_vote_reg_delegation",
  "auth_committee_hot",
  "resign_committee_cold",
]);

type KoiosTxInfoRow = {
  tx_hash: string;
  certificates?: Array<{
    index: number | null;
    type: string;
    info: Record<string, unknown> | null;
  }> | null;
  voting_procedures?: Array<{
    vote: string;
    voter: string;
    voter_role: string;
    proposal_index: number;
    proposal_tx_hash: string;
  }> | null;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!applyRateLimit(req, res, { keySuffix: "txGovernance" })) return;

  const { network, txHashes } = (req.body ?? {}) as {
    network?: unknown;
    txHashes?: unknown;
  };
  if (
    !Array.isArray(txHashes) ||
    txHashes.length > MAX_TX_HASHES ||
    !txHashes.every((hash: unknown): hash is string => typeof hash === "string" && TX_HASH_RE.test(hash))
  ) {
    return res.status(400).json({
      error: `txHashes must be an array of up to ${MAX_TX_HASHES} tx hashes`,
    });
  }
  const base = koiosBase(network);
  if (!base) {
    return res.status(400).json({ error: "network must be 0 or 1" });
  }

  const hashes = [...new Set(txHashes.map((hash) => hash.toLowerCase()))];
  if (hashes.length === 0) {
    const body: TxGovernanceResponse = { items: [] };
    return res.status(200).json(body);
  }

  try {
    const chunks: string[][] = [];
    for (let i = 0; i < hashes.length; i += CHUNK_SIZE) {
      chunks.push(hashes.slice(i, i + CHUNK_SIZE));
    }
    // The transport bounds concurrent reads across all chunks and requests.
    const chunksPromise = Promise.all(
      chunks.map((chunk) =>
        txInfoRows<KoiosTxInfoRow>(base, chunk, {
          _certs: true,
          _governance: true,
          _inputs: false,
          _metadata: false,
          _assets: false,
          _withdrawals: false,
          _scripts: false,
          _bytecode: false,
        }),
      ),
    );
    // The title sweep doesn't depend on tx_info, so it runs alongside it
    // instead of after it: a cold timeline with votes costs the slower of the
    // two Koios reads, not their sum. When no transaction turns out to carry
    // a vote the sweep is wasted for this request, but it is shared and
    // cached per instance (@/lib/governance/koios), so the next caller gets
    // it for free. The catch is attached up front so a failed sweep can never
    // become an unhandled rejection while tx_info is still loading, or when a
    // tx_info failure means nobody awaits it. This handler reports a failed
    // sweep only when it has votes to title (the shared cache may still log a
    // failed refresh it answered from its previous snapshot).
    const titlesPromise = fetchProposalTitleRows(base).then(
      (rows) => ({ ok: true as const, rows }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const chunkResults = await chunksPromise;
    // This endpoint only returns positive governance matches. Unindexed
    // hashes, like transactions without governance events, have no badges.
    const rows = chunkResults.flatMap((result) => result.rows);

    const items: TxGovernanceItem[] = [];
    for (const row of rows) {
      const certs = (row.certificates ?? [])
        .filter((cert) => GOVERNANCE_CERT_TYPES.has(cert.type?.toLowerCase()))
        .map((cert) => ({
          type: cert.type.toLowerCase(),
          drepId:
            typeof cert.info?.drep_id === "string" ? cert.info.drep_id : null,
        }));
      const votes = (row.voting_procedures ?? []).map((vote) => ({
        voterRole: vote.voter_role,
        voteKind: normalizeVote(vote.vote),
        proposalTxHash: vote.proposal_tx_hash,
        proposalIndex: vote.proposal_index,
        proposalTitle: null as string | null,
      }));
      if (certs.length === 0 && votes.length === 0) continue;
      items.push({ txHash: row.tx_hash.toLowerCase(), certs, votes });
    }

    // Join proposal titles onto votes (decoration — best-effort).
    if (items.some((item) => item.votes.length > 0)) {
      try {
        const indexTitles = (rows: readonly KoiosProposalTitleRow[]) =>
          new Map(
            rows.map((row) => [
              `${row.proposal_tx_hash.toLowerCase()}#${row.proposal_index}`,
              row.title,
            ]),
          );
        const snapshot = await titlesPromise;
        if (!snapshot.ok) throw snapshot.error;
        let titleByRef = indexTitles(snapshot.rows);
        // A vote on a proposal the shared snapshot doesn't know yet gets one
        // fresher sweep (see PROPOSAL_TITLES_MISS_MAX_AGE_MS).
        const unknownProposal = items.some((item) =>
          item.votes.some(
            (vote) =>
              !titleByRef.has(
                `${vote.proposalTxHash.toLowerCase()}#${vote.proposalIndex}`,
              ),
          ),
        );
        if (unknownProposal) {
          titleByRef = indexTitles(
            await fetchProposalTitleRows(base, {
              maxAgeMs: PROPOSAL_TITLES_MISS_MAX_AGE_MS,
            }),
          );
        }
        for (const item of items) {
          for (const vote of item.votes) {
            vote.proposalTitle =
              titleByRef.get(
                `${vote.proposalTxHash.toLowerCase()}#${vote.proposalIndex}`,
              ) ?? null;
          }
        }
      } catch (error) {
        console.warn("txGovernance: proposal title join failed:", error);
      }
    }

    const body: TxGovernanceResponse = { items };
    return res.status(200).json(body);
  } catch (error) {
    console.error("txGovernance: failed to fetch from Koios:", error);
    return res
      .status(502)
      .json({ error: "Could not fetch governance activity from Koios" });
  }
}
