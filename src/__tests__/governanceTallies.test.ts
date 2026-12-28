import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { governanceRouter } from "@/server/api/routers/governance";
import type { TRPCContext } from "@/server/api/trpc";

/**
 * The governance router's proposal tallies. Both procedures are public, and
 * refreshProposalTally turns its input into a Koios request made with the
 * server key plus a ProposalTally upsert — so the input shape is the only
 * thing standing between an anonymous caller and both of those.
 */

const proposalVotes = jest.fn<(network: 0 | 1, hash: string, index: number) => Promise<unknown[]>>();
const tallyFindMany = jest.fn<(args: object) => Promise<unknown[]>>();
const tallyFindUnique = jest.fn<(args: object) => Promise<unknown>>();
const tallyUpsert = jest.fn<(args: { create: object }) => Promise<object>>();

// ESM-mode mocking: the router pulls superjson (ESM-only), so this suite is
// registered in ESM_TESTS and mocks with unstable_mockModule.
jest.unstable_mockModule("@/lib/server/koios/votes", () => ({
  __esModule: true,
  proposalVotes,
}));

const TX = "a".repeat(64);
const ID = `${TX}#0`;

function ctx() {
  return {
    ip: "203.0.113.7",
    sessionWallets: [],
    db: {
      proposalTally: {
        findMany: tallyFindMany,
        findUnique: tallyFindUnique,
        upsert: tallyUpsert,
      },
    },
  };
}

let caller: ReturnType<typeof governanceRouter.createCaller>;

beforeEach(async () => {
  jest.clearAllMocks();
  // Drop implementations set with mockResolvedValue so tests stay order-independent.
  proposalVotes.mockReset();
  tallyFindMany.mockResolvedValue([]);
  tallyFindUnique.mockResolvedValue(null);
  tallyUpsert.mockImplementation(async ({ create }) => ({
    ...create,
    updatedAt: new Date(),
  }));
  const { governanceRouter } = await import("@/server/api/routers/governance");
  caller = governanceRouter.createCaller(ctx() as unknown as TRPCContext);
});

describe("refreshProposalTally", () => {
  it("counts the latest vote per voter for a well-formed proposal id", async () => {
    proposalVotes.mockResolvedValueOnce([
      { voter_role: "DRep", voter_id: "a", vote: "Yes" },
      { voter_role: "DRep", voter_id: "b", vote: "No" },
      { voter_role: "DRep", voter_id: "a", vote: "Abstain" },
      { voter_role: "SPO", voter_id: "a", vote: "Yes" },
    ]);

    const out = await caller.refreshProposalTally({ network: 0, proposalId: ID });

    expect(proposalVotes).toHaveBeenCalledWith(0, TX, 0);
    expect(out).toMatchObject({ proposalId: ID, yes: 1, no: 1, abstain: 1, total: 3 });
  });

  it.each([
    ["a path-traversal tx hash", "x/../../../health?#0"],
    ["a tx hash that is not 64 hex chars", `${"a".repeat(63)}#0`],
    ["a non-hex tx hash", `${"g".repeat(64)}#0`],
    ["a missing cert index", TX],
    ["a non-numeric cert index", `${TX}#x`],
    ["an absurd cert index", `${TX}#123456`],
    // Aliases of a real id: Koios resolves them to the same proposal, so
    // accepting them would let one proposal fan out into many cached rows.
    ["an upper-case tx hash", `${"A".repeat(64)}#0`],
    ["a mixed-case tx hash", `${"aB".repeat(32)}#0`],
    ["a cert index with leading zeros", `${TX}#00`],
    ["a padded non-zero cert index", `${TX}#007`],
    ["an extra segment", `${ID}#1`],
    ["a very long string", `${TX}#0${"a".repeat(10_000)}`],
  ])("rejects %s without calling Koios or writing a row", async (_label, proposalId) => {
    await expect(
      caller.refreshProposalTally({ network: 0, proposalId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(proposalVotes).not.toHaveBeenCalled();
    expect(tallyFindUnique).not.toHaveBeenCalled();
    expect(tallyUpsert).not.toHaveBeenCalled();
  });

  it.each([2, -1, 0.5])("rejects network %p", async (network) => {
    await expect(
      caller.refreshProposalTally({ network, proposalId: ID }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(tallyUpsert).not.toHaveBeenCalled();
  });

  it("still serves a fresh cached row without calling Koios", async () => {
    tallyFindUnique.mockResolvedValueOnce({
      proposalId: ID, yes: 3, no: 0, abstain: 0, total: 3, capped: false,
      updatedAt: new Date(),
    });

    const out = await caller.refreshProposalTally({ network: 1, proposalId: ID });

    expect(out).toMatchObject({ yes: 3, total: 3 });
    expect(proposalVotes).not.toHaveBeenCalled();
  });
});

describe("refreshProposalTally under concurrent requests", () => {
  it("reads Koios once for simultaneous refreshes of the same stale tally", async () => {
    let release!: (items: unknown[]) => void;
    const votes = new Promise<unknown[]>((resolve) => { release = resolve; });
    proposalVotes.mockReturnValueOnce(votes);

    const requests = Array.from({ length: 5 }, () =>
      caller.refreshProposalTally({ network: 0, proposalId: ID }),
    );
    // Let every request get past its cache read and reach the shared refresh.
    // Bounded, and released in `finally`, so a regression fails this test
    // alone instead of leaving a refresh in flight for the tests after it.
    try {
      for (let i = 0; i < 200 && tallyFindUnique.mock.calls.length < requests.length; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      release([{ voter_role: "DRep", voter_id: "a", vote: "Yes" }]);
    }
    const results = await Promise.all(requests);

    expect(proposalVotes).toHaveBeenCalledTimes(1);
    expect(tallyUpsert).toHaveBeenCalledTimes(1);
    for (const out of results) {
      expect(out).toMatchObject({ proposalId: ID, yes: 1, total: 1 });
    }
  });

  it("keeps different proposals and networks apart", async () => {
    const other = `${"b".repeat(64)}#0`;
    proposalVotes.mockResolvedValue([]);

    await Promise.all([
      caller.refreshProposalTally({ network: 0, proposalId: ID }),
      caller.refreshProposalTally({ network: 1, proposalId: ID }),
      caller.refreshProposalTally({ network: 0, proposalId: other }),
    ]);

    expect(proposalVotes).toHaveBeenCalledTimes(3);
    expect(tallyUpsert).toHaveBeenCalledTimes(3);
  });

  it("reads Koios again after a completed refresh if the cache still misses", async () => {
    proposalVotes.mockResolvedValue([]);

    await caller.refreshProposalTally({ network: 0, proposalId: ID });
    await caller.refreshProposalTally({ network: 0, proposalId: ID });

    expect(proposalVotes).toHaveBeenCalledTimes(2);
  });

  it("keeps the stale tally when Koios fails without overwriting it", async () => {
    const stale = {
      proposalId: ID, yes: 2, no: 1, abstain: 0, total: 3, capped: false,
      updatedAt: new Date(0),
    };
    tallyFindUnique.mockResolvedValueOnce(stale);
    proposalVotes.mockRejectedValueOnce(new Error("Koios down"));

    const out = await caller.refreshProposalTally({ network: 1, proposalId: ID });

    expect(out).toEqual(stale);
    expect(proposalVotes).toHaveBeenCalledTimes(1);
    expect(tallyUpsert).not.toHaveBeenCalled();
  });

  it("lets a failed refresh be retried instead of pinning its fallback", async () => {
    proposalVotes.mockRejectedValueOnce(new Error("Koios down"));
    const failed = await caller.refreshProposalTally({ network: 0, proposalId: ID });
    expect(failed).toMatchObject({ total: 0 });
    expect(tallyUpsert).not.toHaveBeenCalled();

    proposalVotes.mockResolvedValueOnce([{ voter_role: "DRep", voter_id: "a", vote: "No" }]);
    const retried = await caller.refreshProposalTally({ network: 0, proposalId: ID });

    expect(retried).toMatchObject({ no: 1, total: 1 });
    expect(proposalVotes).toHaveBeenCalledTimes(2);
  });
});

describe("getProposalTallies", () => {
  it("reads the cached rows for well-formed ids", async () => {
    await caller.getProposalTallies({ network: 1, proposalIds: [ID, `${TX}#12`] });

    expect(tallyFindMany).toHaveBeenCalledWith({
      where: { network: 1, proposalId: { in: [ID, `${TX}#12`] } },
    });
  });

  it("accepts as many ids as the proposals list can realistically hold", async () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `${TX}#${i}`);
    await expect(
      caller.getProposalTallies({ network: 0, proposalIds: ids }),
    ).resolves.toEqual([]);
  });

  it("rejects an unbounded id list", async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `${TX}#${i % 1000}`);
    await expect(
      caller.getProposalTallies({ network: 0, proposalIds: ids }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(tallyFindMany).not.toHaveBeenCalled();
  });

  it("rejects a list containing a malformed id", async () => {
    await expect(
      caller.getProposalTallies({ network: 0, proposalIds: [ID, "not-an-id"] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(tallyFindMany).not.toHaveBeenCalled();
  });
});
