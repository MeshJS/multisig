import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";

import { realTestAddresses } from "../testUtils";
import { cleanupFixtures, seedWallet } from "./fixtures";
import { makeWalletCtx } from "./helpers";

/**
 * The ballot router against a real Postgres: who may touch a ballot, the
 * order those checks run in, and the error codes a caller sees. Every
 * procedure that takes a ballotId authorizes against the ballot's wallet
 * before it looks at the ballot's contents, so an outsider learns nothing
 * about a ballot beyond the fact that its id exists (NOT_FOUND vs FORBIDDEN —
 * ids are cuids, so that is not an enumeration risk).
 */

jest.mock("superjson", () => ({
  __esModule: true,
  default: {
    serialize: (value: unknown) => value,
    deserialize: (value: unknown) => value,
  },
}));

jest.mock("@/server/auth", () => ({
  __esModule: true,
  getServerAuthSession: jest.fn(),
}));

const HAVE_DB = !!process.env.DATABASE_URL;
const describeWithDb = HAVE_DB ? describe : describe.skip;

let createCaller: typeof import("@/server/api/root").createCaller;
let db: typeof import("@/server/db").db;
let walletId: string | undefined;

const SIGNER = realTestAddresses.address1;
// Membership is a string comparison against the wallet's signer list, so any
// distinct address will do for the outsider.
const STRANGER = "addr_test1qpstrangerstrangerstrangerstrangerstrangerstrangerstranger";

const PROPOSAL_A = `${"a".repeat(64)}#0`;
const PROPOSAL_B = `${"b".repeat(64)}#1`;

describeWithDb("ballot router", () => {
  beforeAll(async () => {
    ({ createCaller } = await import("@/server/api/root"));
    ({ db } = await import("@/server/db"));
  });

  afterEach(async () => {
    if (walletId) {
      // Ballots have no foreign key to the wallet, so cleanupFixtures leaves them.
      await db.ballot.deleteMany({ where: { walletId } });
      await cleanupFixtures(db, { walletId });
      walletId = undefined;
    }
  });

  /** A wallet with one two-proposal ballot, and callers inside and outside it. */
  async function seedBallot() {
    ({ walletId } = await seedWallet(db, SIGNER));
    const ballot = await db.ballot.create({
      data: {
        walletId,
        description: "Epoch ballot",
        type: 1,
        items: [PROPOSAL_A, PROPOSAL_B],
        itemDescriptions: ["Treasury withdrawal", "Parameter change"],
        choices: ["Yes", "No"],
        anchorUrls: ["", ""],
        anchorHashes: ["", ""],
        rationaleComments: ["", ""],
      },
    });
    return {
      ballotId: ballot.id,
      signer: createCaller(makeWalletCtx(SIGNER, db) as any),
      stranger: createCaller(makeWalletCtx(STRANGER, db) as any),
    };
  }

  describe("a missing ballot is NOT_FOUND, not an internal error", () => {
    const missing = "ballot-that-does-not-exist";

    it.each([
      ["addProposalToBallot", (c: any) =>
        c.ballot.addProposalToBallot({ ballotId: missing, item: PROPOSAL_A, itemDescription: "", choice: "Yes" })],
      ["removeProposalFromBallot", (c: any) =>
        c.ballot.removeProposalFromBallot({ ballotId: missing, index: 0 })],
      ["updateChoice", (c: any) =>
        c.ballot.updateChoice({ ballotId: missing, index: 0, choice: "Yes" })],
      ["updateProposalAnchor", (c: any) =>
        c.ballot.updateProposalAnchor({ ballotId: missing, index: 0, anchorUrl: "https://x" })],
      ["updateProposalRationale", (c: any) =>
        c.ballot.updateProposalRationale({ ballotId: missing, index: 0, rationaleComment: "r" })],
      ["delete", (c: any) => c.ballot.delete({ ballotId: missing })],
    ])("%s", async (_name, call) => {
      const { signer } = await seedBallot();
      await expect(call(signer)).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("an outsider is FORBIDDEN before the index is looked at", () => {
    // Index 99 is out of range for the two-item ballot. If the range check ran
    // first, the outsider would get BAD_REQUEST and learn the ballot's length.
    it.each([
      ["updateChoice", (c: any, ballotId: string) =>
        c.ballot.updateChoice({ ballotId, index: 99, choice: "Yes" })],
      ["updateProposalAnchor", (c: any, ballotId: string) =>
        c.ballot.updateProposalAnchor({ ballotId, index: 99, anchorUrl: "https://x" })],
      ["updateProposalRationale", (c: any, ballotId: string) =>
        c.ballot.updateProposalRationale({ ballotId, index: 99, rationaleComment: "r" })],
    ])("%s with an out-of-range index", async (_name, call) => {
      const { ballotId, stranger } = await seedBallot();
      await expect(call(stranger, ballotId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("cannot add a proposal, and does not learn it is already there", async () => {
      const { ballotId, stranger } = await seedBallot();
      await expect(
        stranger.ballot.addProposalToBallot({
          ballotId,
          item: PROPOSAL_A,
          itemDescription: "",
          choice: "Yes",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("cannot remove a proposal; the ballot is unchanged", async () => {
      const { ballotId, stranger } = await seedBallot();
      await expect(
        stranger.ballot.removeProposalFromBallot({ ballotId, index: 0 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const after = await db.ballot.findUnique({ where: { id: ballotId } });
      expect(after?.items).toEqual([PROPOSAL_A, PROPOSAL_B]);
    });
  });

  describe("a signer gets a client error for a bad position", () => {
    it("rejects an index past the end with BAD_REQUEST", async () => {
      const { ballotId, signer } = await seedBallot();
      await expect(
        signer.ballot.updateChoice({ ballotId, index: 2, choice: "Yes" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        signer.ballot.updateProposalAnchor({ ballotId, index: 2, anchorUrl: "https://x" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        signer.ballot.updateProposalRationale({ ballotId, index: 2, rationaleComment: "r" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("rejects removing past the end instead of reporting a silent no-op", async () => {
      const { ballotId, signer } = await seedBallot();
      await expect(
        signer.ballot.removeProposalFromBallot({ ballotId, index: 2 }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const after = await db.ballot.findUnique({ where: { id: ballotId } });
      expect(after?.items).toEqual([PROPOSAL_A, PROPOSAL_B]);
    });

    it.each([-1, 0.5])("rejects index %p at input validation and writes nothing", async (index) => {
      const { ballotId, signer } = await seedBallot();
      await expect(
        signer.ballot.updateChoice({ ballotId, index, choice: "Abstain" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        signer.ballot.removeProposalFromBallot({ ballotId, index }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const after = await db.ballot.findUnique({ where: { id: ballotId } });
      expect(after?.choices).toEqual(["Yes", "No"]);
      expect(after?.items).toEqual([PROPOSAL_A, PROPOSAL_B]);
    });

    it("reports a duplicate proposal as CONFLICT", async () => {
      const { ballotId, signer } = await seedBallot();
      await expect(
        signer.ballot.addProposalToBallot({
          ballotId,
          item: PROPOSAL_B,
          itemDescription: "again",
          choice: "No",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });
  });

  describe("a signer's edits still land", () => {
    it("updates a choice, anchor and rationale at a valid index", async () => {
      const { ballotId, signer } = await seedBallot();
      await signer.ballot.updateChoice({ ballotId, index: 1, choice: "Abstain" });
      await signer.ballot.updateProposalAnchor({
        ballotId,
        index: 0,
        anchorUrl: "https://example.com/r.json",
        anchorHash: "f".repeat(64),
      });
      await signer.ballot.updateProposalRationale({ ballotId, index: 1, rationaleComment: "Too early" });

      const after = await db.ballot.findUnique({ where: { id: ballotId } });
      expect(after?.choices).toEqual(["Yes", "Abstain"]);
      expect(after?.anchorUrls).toEqual(["https://example.com/r.json", ""]);
      expect(after?.anchorHashes).toEqual(["f".repeat(64), ""]);
      expect(after?.rationaleComments).toEqual(["", "Too early"]);
    });

    it("adds and removes proposals, keeping the parallel arrays aligned", async () => {
      const { ballotId, signer } = await seedBallot();
      const proposalC = `${"c".repeat(64)}#2`;
      await signer.ballot.addProposalToBallot({
        ballotId,
        item: proposalC,
        itemDescription: "Info action",
        choice: "Yes",
        rationaleComment: "Fine",
      });
      await signer.ballot.removeProposalFromBallot({ ballotId, index: 0 });

      const after = await db.ballot.findUnique({ where: { id: ballotId } });
      expect(after?.items).toEqual([PROPOSAL_B, proposalC]);
      expect(after?.choices).toEqual(["No", "Yes"]);
      expect(after?.itemDescriptions).toEqual(["Parameter change", "Info action"]);
      expect(after?.rationaleComments).toEqual(["", "Fine"]);
    });

    it("deletes the ballot", async () => {
      const { ballotId, signer } = await seedBallot();
      await signer.ballot.delete({ ballotId });
      expect(await db.ballot.findUnique({ where: { id: ballotId } })).toBeNull();
    });
  });
});
