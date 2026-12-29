import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";

const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, options?: unknown) => boolean>();

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: applyRateLimitMock,
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;
let resetProposalTitleCache: () => void;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/governance/txGovernance"));
  ({ resetProposalTitleCache } = await import("@/lib/governance/koios"));
});

const VOTE_TX = "ab".repeat(32);
const CERT_TX = "cd".repeat(32);
const PLAIN_TX = "ee".repeat(32);
const PROPOSAL_TX = "12".repeat(32);
const DREP_ID = "drep1yvh7vvcr5hz2j87uhpwsw3f7p69szxufg0gsmyc5lx9umnq0lqsla";

/**
 * fetch mock that routes by URL substring; handlers receive the parsed
 * request body (tx_info is a POST). Unmatched URLs 404.
 */
function mockKoios(
  routes: Record<string, unknown[] | ((body: any) => unknown)>,
) {
  global.fetch = jest.fn(async (input: unknown, init?: unknown) => {
    const url = String(input);
    for (const [needle, result] of Object.entries(routes)) {
      if (url.includes(needle)) {
        const requestBody = (init as { body?: string } | undefined)?.body;
        const body =
          typeof result === "function"
            ? result(requestBody ? JSON.parse(requestBody) : undefined)
            : result;
        return { ok: true, status: 200, json: async () => body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }) as never;
}

function govRequest(body: Record<string, unknown> = {}): NextApiRequest {
  return {
    method: "POST",
    body: { network: "0", txHashes: [VOTE_TX, CERT_TX, PLAIN_TX], ...body },
  } as unknown as NextApiRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  applyRateLimitMock.mockReturnValue(true);
  // The title sweep is cached per server instance; each case starts cold.
  resetProposalTitleCache();
});

describe("txGovernance API", () => {
  it("rejects non-POST requests", async () => {
    const res = createMockResponse();
    await handler({ method: "GET", body: {} } as unknown as NextApiRequest, res);
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("rejects malformed, non-array, and oversized txHashes", async () => {
    for (const txHashes of [
      "not-an-array",
      [VOTE_TX, "nothex"],
      [VOTE_TX.slice(0, 60)],
      Array.from({ length: 501 }, () => VOTE_TX),
      [42],
    ]) {
      const res = createMockResponse();
      await handler(govRequest({ txHashes }), res);
      expect(res.status).toHaveBeenCalledWith(400);
    }
  });

  it("rejects an unknown network", async () => {
    const res = createMockResponse();
    await handler(govRequest({ network: "9" }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("stops when rate limited", async () => {
    applyRateLimitMock.mockReturnValue(false);
    global.fetch = jest.fn() as never;
    const res = createMockResponse();
    await handler(govRequest(), res);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it("returns empty items for an empty hash list without calling Koios", async () => {
    global.fetch = jest.fn() as never;
    const res = createMockResponse();
    await handler(govRequest({ txHashes: [] }), res);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect((res.json as jest.Mock).mock.calls[0]?.[0]).toEqual({ items: [] });
  });

  it("keeps governance certs, drops stake/pool certs, normalizes votes, joins titles", async () => {
    mockKoios({
      "/tx_info": [
        {
          tx_hash: VOTE_TX.toUpperCase(), // response keys must lowercase
          certificates: [],
          voting_procedures: [
            {
              vote: "yes",
              voter: DREP_ID,
              voter_role: "DRep",
              proposal_index: 3,
              proposal_tx_hash: PROPOSAL_TX,
            },
          ],
        },
        {
          tx_hash: CERT_TX,
          certificates: [
            { index: 0, type: "stake_registration", info: {} },
            { index: 1, type: "drep_registration", info: { drep_id: DREP_ID, deposit: "500000000" } },
          ],
          voting_procedures: [],
        },
        { tx_hash: PLAIN_TX, certificates: [], voting_procedures: [] },
      ],
      "/proposal_list": [
        {
          proposal_id: "gov_action1aaa",
          proposal_type: "InfoAction",
          title: "Hard Fork to Protocol Version 11",
          proposal_tx_hash: PROPOSAL_TX,
          proposal_index: 3,
        },
      ],
    });
    const res = createMockResponse();

    await handler(govRequest(), res);

    expect(res.status).toHaveBeenCalledWith(200);
    const body = (res.json as jest.Mock).mock.calls[0]?.[0] as {
      items: Array<Record<string, any>>;
    };
    // PLAIN_TX has no governance content — omitted.
    expect(body.items).toHaveLength(2);
    const voteItem = body.items.find((item) => item.txHash === VOTE_TX)!;
    expect(voteItem.certs).toEqual([]);
    expect(voteItem.votes).toEqual([
      {
        voterRole: "DRep",
        voteKind: "Yes",
        proposalTxHash: PROPOSAL_TX,
        proposalIndex: 3,
        proposalTitle: "Hard Fork to Protocol Version 11",
      },
    ]);
    const certItem = body.items.find((item) => item.txHash === CERT_TX)!;
    // stake_registration filtered out; only the drep cert survives.
    expect(certItem.certs).toEqual([
      { type: "drep_registration", drepId: DREP_ID },
    ]);
  });

  it("dedupes input hashes and chunks tx_info calls at 50 (Koios ~5KB POST cap)", async () => {
    const manyHashes = Array.from({ length: 120 }, (_, i) =>
      i.toString(16).padStart(64, "0"),
    );
    const bodies: string[][] = [];
    mockKoios({
      "/tx_info": (body: any) => {
        bodies.push(body._tx_hashes);
        return [];
      },
      "/proposal_list": [],
    });
    const res = createMockResponse();

    await handler(
      govRequest({ txHashes: [...manyHashes, manyHashes[0]!.toUpperCase()] }),
      res,
    );

    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toHaveLength(50);
    expect(bodies[1]).toHaveLength(50);
    expect(bodies[2]).toHaveLength(20); // duplicate deduped, not 21
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("targets preprod Koios for network 0 and passes the governance flags", async () => {
    let captured: any;
    mockKoios({
      "/tx_info": (body: any) => {
        captured = body;
        return [];
      },
    });
    const res = createMockResponse();

    await handler(govRequest({ txHashes: [VOTE_TX] }), res);

    expect(String((global.fetch as jest.Mock).mock.calls[0]?.[0])).toContain(
      "https://preprod.koios.rest/api/v1/tx_info",
    );
    expect(captured).toMatchObject({ _certs: true, _governance: true, _inputs: false });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("still returns items when the title join fails", async () => {
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/tx_info")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              tx_hash: VOTE_TX,
              certificates: [],
              voting_procedures: [
                {
                  vote: "no",
                  voter: DREP_ID,
                  voter_role: "DRep",
                  proposal_index: 0,
                  proposal_tx_hash: PROPOSAL_TX,
                },
              ],
            },
          ],
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    }) as never;
    const res = createMockResponse();

    await handler(govRequest({ txHashes: [VOTE_TX] }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    const body = (res.json as jest.Mock).mock.calls[0]?.[0] as {
      items: Array<Record<string, any>>;
    };
    expect(body.items[0]!.votes[0]).toMatchObject({
      voteKind: "No",
      proposalTitle: null,
    });
  });

  it("reuses the title sweep across timeline requests", async () => {
    const voteRow = {
      tx_hash: VOTE_TX,
      certificates: [],
      voting_procedures: [
        {
          vote: "no",
          voter: DREP_ID,
          voter_role: "DRep",
          proposal_index: 3,
          proposal_tx_hash: PROPOSAL_TX,
        },
      ],
    };
    mockKoios({
      "/tx_info": [voteRow],
      "/proposal_list": [
        {
          proposal_id: "gov_action1aaa",
          proposal_type: "InfoAction",
          title: "Cached title",
          proposal_tx_hash: PROPOSAL_TX,
          proposal_index: 3,
        },
      ],
    });

    await handler(govRequest({ txHashes: [VOTE_TX] }), createMockResponse());
    const res = createMockResponse();
    await handler(govRequest({ txHashes: [VOTE_TX] }), res);

    const urls = (global.fetch as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(urls.filter((u) => u.includes("/tx_info"))).toHaveLength(2);
    expect(urls.filter((u) => u.includes("/proposal_list"))).toHaveLength(1);
    const body = (res.json as jest.Mock).mock.calls[0]?.[0] as {
      items: Array<Record<string, any>>;
    };
    expect(body.items[0]!.votes[0].proposalTitle).toBe("Cached title");
  });

  it("re-sweeps titles for a vote on a proposal the cached snapshot lacks", async () => {
    const clock = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      let titleSweeps = 0;
      mockKoios({
        "/tx_info": [
          {
            tx_hash: VOTE_TX,
            certificates: [],
            voting_procedures: [
              {
                vote: "yes",
                voter: DREP_ID,
                voter_role: "DRep",
                proposal_index: 0,
                proposal_tx_hash: PROPOSAL_TX,
              },
            ],
          },
        ],
        "/proposal_list": () =>
          titleSweeps++ === 0
            ? []
            : [
                {
                  proposal_id: "gov_action1new",
                  proposal_type: "InfoAction",
                  title: "New",
                  proposal_tx_hash: PROPOSAL_TX,
                  proposal_index: 0,
                },
              ],
      });

      await handler(govRequest({ txHashes: [VOTE_TX] }), createMockResponse());
      expect(titleSweeps).toBe(1);

      clock.mockReturnValue(1_060_000);
      const res = createMockResponse();
      await handler(govRequest({ txHashes: [VOTE_TX] }), res);
      expect(titleSweeps).toBe(2);
      const body = (res.json as jest.Mock).mock.calls[0]?.[0] as {
        items: Array<Record<string, any>>;
      };
      expect(body.items[0]!.votes[0].proposalTitle).toBe("New");
    } finally {
      clock.mockRestore();
    }
  });

  it("starts the title sweep alongside tx_info, not after it", async () => {
    // tx_info is held open until the test releases it: if the handler waited
    // for it before sweeping titles, proposal_list would not be requested yet.
    let releaseTxInfo!: () => void;
    const txInfoHeld = new Promise<void>((resolve) => {
      releaseTxInfo = resolve;
    });
    const requested: string[] = [];
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      requested.push(url);
      if (url.includes("/tx_info")) {
        await txInfoHeld;
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              tx_hash: VOTE_TX,
              certificates: [],
              voting_procedures: [
                {
                  vote: "yes",
                  voter: DREP_ID,
                  voter_role: "DRep",
                  proposal_index: 3,
                  proposal_tx_hash: PROPOSAL_TX,
                },
              ],
            },
          ],
        };
      }
      if (url.includes("/proposal_list")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              proposal_id: "gov_action1aaa",
              proposal_type: "InfoAction",
              title: "Parallel title",
              proposal_tx_hash: PROPOSAL_TX,
              proposal_index: 3,
            },
          ],
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as never;
    const res = createMockResponse();

    const done = handler(govRequest({ txHashes: [VOTE_TX] }), res);
    for (let i = 0; i < 20 && requested.length < 2; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(requested.some((u) => u.includes("/tx_info"))).toBe(true);
    expect(requested.some((u) => u.includes("/proposal_list"))).toBe(true);
    expect(res.status).not.toHaveBeenCalled();

    releaseTxInfo();
    await done;

    expect(res.status).toHaveBeenCalledWith(200);
    const body = (res.json as jest.Mock).mock.calls[0]?.[0] as {
      items: Array<Record<string, any>>;
    };
    expect(body.items[0]!.votes[0].proposalTitle).toBe("Parallel title");
    // One sweep served the join; no second proposal_list request.
    expect(requested.filter((u) => u.includes("/proposal_list"))).toHaveLength(1);
  });

  it("stays quiet about a failed title sweep when no transaction carries a vote", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      global.fetch = jest.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes("/tx_info")) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              {
                tx_hash: CERT_TX,
                certificates: [
                  { index: 0, type: "drep_registration", info: { drep_id: DREP_ID } },
                ],
                voting_procedures: [],
              },
            ],
          };
        }
        return { ok: false, status: 500, json: async () => ({}) };
      }) as never;
      const res = createMockResponse();

      await handler(govRequest({ txHashes: [CERT_TX] }), res);

      expect(res.status).toHaveBeenCalledWith(200);
      const body = (res.json as jest.Mock).mock.calls[0]?.[0] as {
        items: Array<Record<string, any>>;
      };
      expect(body.items).toEqual([
        { txHash: CERT_TX, certs: [{ type: "drep_registration", drepId: DREP_ID }], votes: [] },
      ]);
      // The titles were never needed, so their failure is not reported.
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("answers 502 without an unhandled rejection when tx_info and the sweep both fail", async () => {
    // Jest fails the test on its own if a rejection is left unhandled.
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      })) as never;
      const res = createMockResponse();

      await handler(govRequest({ txHashes: [VOTE_TX] }), res);

      expect(res.status).toHaveBeenCalledWith(502);
    } finally {
      error.mockRestore();
    }
  });

  it("returns 502 when Koios is unreachable", async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })) as never;
    const res = createMockResponse();

    await handler(govRequest(), res);

    expect(res.status).toHaveBeenCalledWith(502);
  });
});
