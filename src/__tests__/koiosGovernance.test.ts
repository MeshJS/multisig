import { beforeEach, afterEach, it, expect, jest } from "@jest/globals";
import { bech32 } from "@scure/base";
import { drep129, getGovernanceReader } from "@/lib/koios/governance";
import { getProvider } from "@/utils/get-provider";
import { proposalVotes } from "@/lib/server/koios/votes";
import { fetchDrepStatus } from "@/lib/governance/drep-status";
import { getProposalStatus } from "@/lib/governance";
import {
  summarizeDRepVotes,
  type DRepVoteRecord,
} from "@/lib/governance/drep-votes";
import type { ProposalDetails } from "@/types/governance";
import handler from "@/pages/api/koios";
import { createMockResponse, makeApiRequest } from "./apiTestUtils";

const original = global.fetch;
const mock = jest.fn<typeof fetch>();
beforeEach(() => {
  global.fetch = mock.mockReset();
});
afterEach(() => {
  global.fetch = original;
});
const hash = "ab".repeat(32);
const second = "bc".repeat(32);
const hex = "41".repeat(28);
const encode = (prefix: string, bytes: string) =>
  bech32.encode(prefix, bech32.toWords(Buffer.from(bytes, "hex")));
const key = encode("drep", "22" + hex);
const script = encode("drep", "23" + hex);
const proposal = {
  proposal_tx_hash: hash,
  proposal_index: 1,
  proposal_id: encode("gov_action", hash + "01"),
  proposal_type: "TreasuryWithdrawals",
  deposit: "100000000",
  return_address: "stake_test",
  proposed_epoch: 812,
  expiration: 843,
  expired_epoch: null,
  dropped_epoch: null,
  enacted_epoch: null,
  ratified_epoch: null,
  meta_url: "ipfs://example",
  meta_hash: second,
  meta_json: { body: { title: "Budget" } },
  withdrawal: [{ stake_address: "stake_test", amount: "9007199254740993" }],
  param_proposal: { min_pool_cost: "123" },
};
const record = {
  drep_id: script,
  hex,
  has_script: true,
  drep_status: "registered",
  active: false,
  expires_epoch_no: 300,
  amount: "5000000",
};
const vote = {
  voter_role: "DRep",
  voter_id: key,
  block_time: 123,
  vote: "Yes",
  vote_tx_hash: hash,
  meta_url: "ipfs://rationale",
  meta_hash: hash,
};

it("preserves both credential kinds for CIP-105 and CIP-129 DRep IDs", () => {
  expect(drep129(encode("drep", hex))).toBe(key);
  expect(drep129(encode("drep_vkh", hex))).toBe(key);
  expect(drep129(encode("drep_script", hex))).toBe(script);
  expect(drep129(script)).toBe(script);
  expect(drep129(key)).toBe(key);
  expect(() => drep129(encode("drep", "20" + hex))).toThrow();
});

it("keeps registration separate from activity and propagates an unavailable endpoint", async () => {
  const provider = getProvider(0);
  mock
    .mockResolvedValueOnce(Response.json([record]))
    .mockResolvedValueOnce(
      Response.json([{ ...record, drep_status: "deregistered", active: true }]),
    )
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(
    fetchDrepStatus(provider, encode("drep_script", hex)),
  ).resolves.toEqual({ active: true });
  expect(mock.mock.calls[0]?.[1]?.body).toBe(
    JSON.stringify({ _drep_ids: [script] }),
  );
  await expect(fetchDrepStatus(provider, script)).resolves.toEqual({
    active: false,
  });
  await expect(fetchDrepStatus(provider, script)).resolves.toEqual({
    active: false,
  });
  await expect(fetchDrepStatus(provider, script)).rejects.toMatchObject({
    status: 502,
  });
  expect(
    mock.mock.calls.every(
      ([url]) =>
        typeof url === "string" &&
        url.startsWith("https://preprod.koios.rest/"),
    ),
  ).toBe(true);
});

it("filters the registered directory before paging and only loads visible metadata", async () => {
  const reader = getGovernanceReader(0);
  const ids = Array.from({ length: 80 }, (_, i) => "drep" + String(i).padStart(2, "0"));
  const metadataIds: string[][] = [];
  mock.mockImplementation(async (input, init) => {
    if (typeof input !== "string") throw new Error("Expected a Koios URL");
    const url = new URL(input);
    if (url.pathname.endsWith("/drep_list")) {
      expect(url.searchParams.get("registered")).toBe("eq.true");
      expect(url.searchParams.get("order")).toBe("drep_id.asc");
      return Response.json(ids.map((drep_id) => ({ drep_id })));
    }
    if (typeof init?.body !== "string") throw new Error("Expected a JSON body");
    const batch = (JSON.parse(init.body) as { _drep_ids: string[] })._drep_ids;
    if (url.pathname.endsWith("/drep_metadata")) {
      metadataIds.push(batch);
      return Response.json([]);
    }
    return Response.json(batch.reverse().map((drep_id) => ({
      ...record,
      drep_id,
      active: drep_id >= "drep76",
      drep_status: drep_id === "drep79" ? "deregistered" : "registered",
      amount: drep_id === "drep00" ? "9007199254740993" : "1",
    })));
  });
  const [first, second] = await Promise.all([
    reader.directory(1, 2, "asc", "active"),
    reader.directory(2, 2, "asc", "active"),
  ]);
  expect(first.counts).toEqual({ all: 79, active: 3, inactive: 76 });
  expect(first.totalLovelace).toBe("9007199254741071");
  expect(second.counts).toEqual(first.counts);
  expect(first.profiles.map((p) => p.details.drep_id)).toEqual(["drep76", "drep77"]);
  expect(second.profiles.map((p) => p.details.drep_id)).toEqual(["drep78"]);
  expect(metadataIds).toEqual([["drep76", "drep77"], ["drep78"]]);
  const inactive = await reader.directory(1, 1, "desc", "inactive");
  expect(inactive.profiles[0]?.details.drep_id).toBe("drep75");
  const all = await reader.directory(1, 1, "asc", "all");
  expect(all.profiles[0]?.details.drep_id).toBe("drep00");
  const urls = mock.mock.calls.map(([url]) => url);
  expect(urls.filter((url) => typeof url === "string" && url.includes("/drep_list"))).toHaveLength(1);
  expect(urls.filter((url) => typeof url === "string" && url.includes("/drep_info"))).toHaveLength(2);
});

it("retries an incomplete directory and distinguishes an empty filter from a failure", async () => {
  const reader = getGovernanceReader(1);
  mock
    .mockResolvedValueOnce(Response.json([{ drep_id: script }]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([{ drep_id: script }]))
    .mockResolvedValueOnce(Response.json([record]));
  await expect(reader.directory(1, 25, "asc", "active")).rejects.toMatchObject({ status: 502 });
  await expect(reader.directory(1, 25, "asc", "active")).resolves.toEqual({
    counts: { all: 1, active: 0, inactive: 1 },
    totalLovelace: record.amount,
    profiles: [],
  });
  expect(mock).toHaveBeenCalledTimes(4);
});

it("batches profiles by ID, tolerates missing metadata and preserves delegation amounts", async () => {
  const reader = getGovernanceReader(1);
  mock
    .mockResolvedValueOnce(
      Response.json([
        { ...record, registered: true },
        { ...record, drep_id: key, has_script: false, registered: false },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json([
        {
          ...record,
          drep_id: key,
          has_script: false,
          drep_status: "deregistered",
        },
        record,
      ]),
    )
    .mockResolvedValueOnce(
      Response.json([
        {
          drep_id: script,
          hex,
          meta_url: "ipfs://example",
          meta_hash: hash,
          meta_json: { body: { givenName: "Example" } },
        },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json([{ stake_address: "stake1", amount: "9007199254740993" }]),
    )
    .mockResolvedValueOnce(
      Response.json([
        { update_tx_hash: hash, cert_index: 0, action: "registered" },
      ]),
    );
  await expect(reader.profiles(2, 2, "asc")).resolves.toMatchObject([
    {
      details: {
        drep_id: script,
        active: true,
        is_active: false,
        expires_epoch_no: 300,
      },
      metadata: { json_metadata: { body: { givenName: "Example" } } },
    },
    { details: { drep_id: key, active: false }, metadata: null },
  ]);
  expect(mock.mock.calls[0]?.[0]).toContain("offset=2");
  expect(mock.mock.calls[1]?.[1]?.body).toBe(
    JSON.stringify({ _drep_ids: [script, key] }),
  );
  await expect(
    reader.get("/governance/dreps/" + script + "/delegators"),
  ).resolves.toEqual([{ address: "stake1", amount: "9007199254740993" }]);
  await expect(
    reader.get("/governance/dreps/" + script + "/updates?order=desc"),
  ).resolves.toEqual([{ tx_hash: hash, cert_index: 0, action: "registered" }]);
});

it("serves details, parameters, withdrawals and both metadata identifiers from one page", async () => {
  const provider = getProvider(1);
  const path = "/governance/proposals/" + hash + "/1";
  mock.mockResolvedValueOnce(Response.json([proposal]));
  const list = await provider.get<ProposalDetails[]>(
    "/governance/proposals?page=3&count=5&order=desc",
  );
  expect(mock.mock.calls[0]?.[0]).toContain("offset=10");
  expect(list).toMatchObject([
    {
      tx_hash: hash,
      cert_index: 1,
      governance_type: "treasury_withdrawals",
      expiration: 843,
    },
  ]);
  expect(getProposalStatus(await provider.get<ProposalDetails>(path))).toBe(
    "active",
  );
  await expect(provider.get(path + "/parameters")).resolves.toMatchObject({
    parameters: proposal.param_proposal,
  });
  await expect(provider.get(path + "/withdrawals")).resolves.toEqual(
    proposal.withdrawal,
  );
  for (const id of [hash + "/1", proposal.proposal_id]) {
    await expect(
      provider.get("/governance/proposals/" + id + "/metadata"),
    ).resolves.toMatchObject({
      url: proposal.meta_url,
      hash: second,
      json_metadata: proposal.meta_json,
    });
  }
  expect(mock).toHaveBeenCalledTimes(1);
});

it("retains terminal epochs, null expiration, and reads the matching epoch end", async () => {
  const provider = getProvider(0);
  mock
    .mockResolvedValueOnce(
      Response.json([
        {
          ...proposal,
          expiration: null,
          ratified_epoch: 821,
          enacted_epoch: 822,
        },
      ]),
    )
    .mockResolvedValueOnce(Response.json([{ epoch_no: 842 }]))
    .mockResolvedValueOnce(
      Response.json([{ epoch_no: 842, end_time: 123456 }]),
    );
  const p = await provider.get<ProposalDetails>(
    "/governance/proposals/" + hash + "/1",
  );
  expect(getProposalStatus(p)).toBe("enacted");
  expect(p.expiration).toBeNull();
  await expect(provider.get("/epochs/latest")).resolves.toEqual({
    epoch: 842,
    end_time: 123456,
  });
  expect(mock.mock.calls[2]?.[0]).toContain("_epoch_no=842");
});

it("orders repeat votes by ledger index and retains independent rationale and voter roles", async () => {
  const next = { ...vote, vote: "No", vote_tx_hash: second };
  mock
    .mockResolvedValueOnce(Response.json([proposal]))
    .mockResolvedValueOnce(
      Response.json([
        next,
        vote,
        { ...vote, voter_role: "SPO", vote_tx_hash: null },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json([
        { tx_hash: second, tx_block_index: 5 },
        { tx_hash: hash, tx_block_index: 1 },
      ]),
    );
  const rows = await proposalVotes(0, hash, 1);
  expect(mock.mock.calls[1]?.[0]).toContain(
    "_proposal_id=" + proposal.proposal_id,
  );
  expect(
    rows.filter((r) => r.voter_role === "DRep").map((r) => r.vote),
  ).toEqual(["Yes", "No"]);
  expect(rows.at(-1)?.meta_url).toBe("ipfs://rationale");
  expect(mock).toHaveBeenCalledTimes(3);
});

it("keeps raw DRep vote history separate from latest-vote totals", async () => {
  const reader = getGovernanceReader(0);
  mock.mockResolvedValueOnce(
    Response.json([
      {
        ...vote,
        ...proposal,
        vote: "No",
        vote_tx_hash: second,
        block_time: 456,
      },
      { ...vote, ...proposal },
    ]),
  );
  const path = "/governance/dreps/" + key + "/votes?order=asc&count=1&page=";
  const rows = [
    ...(await reader.get<DRepVoteRecord[]>(path + "1")),
    ...(await reader.get<DRepVoteRecord[]>(path + "2")),
  ];
  expect(rows.map((r) => r.tx_hash)).toEqual([hash, second]);
  expect(summarizeDRepVotes(rows).statistics).toEqual({
    total: 1,
    yes: 0,
    no: 1,
    abstain: 0,
  });
  expect(mock).toHaveBeenCalledTimes(1);
});

it("rejects arbitrary governance queries before making an upstream request", async () => {
  for (const body of [
    { network: 0, operation: "proposal", hash, index: 1, query: "extra" },
    { network: 1, operation: "drep", drep: "../tip" },
    { network: 1, operation: "proposals", page: 1, count: 101, order: "asc" },
    { network: 2, operation: "epoch" },
  ]) {
    const res = createMockResponse();
    await handler(
      makeApiRequest({
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      res,
    );
    expect(res.statusCode).toBe(400);
  }
  expect(mock).not.toHaveBeenCalled();
});
