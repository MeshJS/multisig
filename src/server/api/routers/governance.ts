import { z } from "zod";
import { createTRPCRouter, publicProcedure, type TRPCContext } from "@/server/api/trpc";
import { proposalVotes } from "@/lib/server/koios/votes";
import { parseProposalId } from "@/lib/governance";

const REFRESH_TTL_MS = 10 * 60 * 1000;

// Keep the persisted key canonical across both public procedures.
const proposalIdSchema = z
  .string()
  .regex(/^[0-9a-f]{64}#(0|[1-9]\d{0,3})$/, "Expected <txHash>#<certIndex>");
const networkSchema = z.number().int().min(0).max(1);
// The proposals list sends every id it has loaded, and "load more" only ever
// grows that list. This is far above the number of governance actions either
// network has, so it bounds the read without cutting off a real client.
const MAX_TALLY_IDS = 1000;

type TallyChoice = "yes" | "no" | "abstain";

interface TallyResult {
  proposalId: string;
  yes: number;
  no: number;
  abstain: number;
  total: number;
  capped: boolean;
  updatedAt?: Date;
}

type TallyRow = {
  proposalId: string;
  yes: number;
  no: number;
  abstain: number;
  total: number;
  capped: boolean;
  updatedAt: Date;
};

const toResult = (row: TallyRow): TallyResult => ({
  proposalId: row.proposalId,
  yes: row.yes,
  no: row.no,
  abstain: row.abstain,
  total: row.total,
  capped: row.capped,
  updatedAt: row.updatedAt,
});

// Share the Koios read and database write per network and proposal in this process.
const inFlightRefreshes = new Map<string, Promise<TallyResult>>();

async function recomputeTally(
  db: TRPCContext["db"],
  network: number,
  proposalId: string,
  cached: TallyRow | null,
): Promise<TallyResult> {
  try {
    const { txHash, certIndex } = parseProposalId(proposalId);
    const rows = await proposalVotes(network === 0 ? 0 : 1, txHash, certIndex);
    const latestVotes = new Map<string, TallyChoice>();
    for (const { voter_role, voter_id, vote } of rows) {
      latestVotes.set(`${voter_role}:${voter_id}`, vote.toLowerCase() as TallyChoice);
    }
    // The shared transport either completes every page or rejects the read.
    const capped = false;
    let yes = 0;
    let no = 0;
    let abstain = 0;
    for (const choice of latestVotes.values()) {
      if (choice === "yes") yes++;
      else if (choice === "no") no++;
      else abstain++;
    }
    const total = yes + no + abstain;

    const row = await db.proposalTally.upsert({
      where: { network_proposalId: { network, proposalId } },
      create: { network, proposalId, yes, no, abstain, total, capped },
      update: { yes, no, abstain, total, capped },
    });

    return toResult(row);
  } catch {
    // If the refresh fails, return the stale cached row when available,
    // otherwise a zeroed tally so the card just renders "no votes".
    if (cached) return toResult(cached);
    return {
      proposalId,
      yes: 0,
      no: 0,
      abstain: 0,
      total: 0,
      capped: false,
    };
  }
}

export const governanceRouter = createTRPCRouter({
  getProposalTallies: publicProcedure
    .input(
      z.object({
        network: networkSchema,
        proposalIds: z.array(proposalIdSchema).max(MAX_TALLY_IDS),
      }),
    )
    .query(async ({ ctx, input }) => {
      if (input.proposalIds.length === 0) {
        return [] as TallyResult[];
      }

      const rows = await ctx.db.proposalTally.findMany({
        where: {
          network: input.network,
          proposalId: { in: input.proposalIds },
        },
      });

      return rows.map((row) => ({
        proposalId: row.proposalId,
        yes: row.yes,
        no: row.no,
        abstain: row.abstain,
        total: row.total,
        capped: row.capped,
        updatedAt: row.updatedAt,
      }));
    }),

  refreshProposalTally: publicProcedure
    .input(
      z.object({
        network: networkSchema,
        proposalId: proposalIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }): Promise<TallyResult> => {
      const { network, proposalId } = input;

      // Serve a recently-refreshed row without re-hitting Koios.
      const cached = await ctx.db.proposalTally.findUnique({
        where: { network_proposalId: { network, proposalId } },
      });
      if (cached && Date.now() - cached.updatedAt.getTime() < REFRESH_TTL_MS) {
        return toResult(cached);
      }

      // Once the cache expires, many visitors can request the same tally at once.
      const key = `${network}:${proposalId}`;
      const running = inFlightRefreshes.get(key);
      if (running) return running;

      const refresh = recomputeTally(ctx.db, network, proposalId, cached).finally(
        () => inFlightRefreshes.delete(key),
      );
      inFlightRefreshes.set(key, refresh);
      return refresh;
    }),
});
