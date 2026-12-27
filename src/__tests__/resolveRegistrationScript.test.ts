import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => boolean>();
const providerGetMock: jest.Mock = jest.fn();
const deserializeAddressMock: jest.Mock = jest.fn();

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: addCorsHeadersMock,
  cors: corsMock,
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: applyRateLimitMock,
}));

jest.mock("@/utils/get-provider", () => ({
  __esModule: true,
  getProvider: () => ({
    get: providerGetMock,
  }),
}));

jest.mock("@meshsdk/core", () => ({
  __esModule: true,
  deserializeAddress: (address: string) => deserializeAddressMock(address),
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;
let MAX_SCRIPT_LOOKUPS: number;

beforeAll(async () => {
  ({ default: handler, MAX_SCRIPT_LOOKUPS } = await import(
    "../pages/api/v1/resolveRegistrationScript"
  ));
});

beforeEach(() => {
  jest.clearAllMocks();
  applyRateLimitMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
});

const txHash = "a".repeat(64);
const scriptHash = "1".repeat(56);
const scriptAddress = "addr_test1scriptaddress";
const keyAddress = "addr_test1keyaddress";

function makeRequest(query: Record<string, string>): NextApiRequest {
  return {
    method: "GET",
    headers: {},
    query,
  } as unknown as NextApiRequest;
}

describe("resolveRegistrationScript API", () => {
  it("rejects an invalid txHash", async () => {
    const res = createMockResponse();
    await handler(makeRequest({ txHash: "not-a-hash", network: "0" }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("resolves script candidates from the transaction's addresses", async () => {
    (providerGetMock as any).mockImplementation(async (path: string) => {
      if (path === `/txs/${txHash}/utxos`) {
        return {
          inputs: [{ address: scriptAddress }],
          outputs: [{ address: scriptAddress }, { address: keyAddress }],
        };
      }
      if (path === `/scripts/${scriptHash}/json`) {
        return {
          json: {
            type: "atLeast",
            required: 2,
            scripts: [
              { type: "sig", keyHash: "b".repeat(56) },
              { type: "sig", keyHash: "c".repeat(56) },
            ],
          },
        };
      }
      throw new Error(`Unexpected provider path: ${path}`);
    });
    deserializeAddressMock.mockImplementation((address) => {
      if (address === scriptAddress) {
        return {
          pubKeyHash: "",
          scriptHash,
          stakeCredentialHash: "",
          stakeScriptCredentialHash: "2".repeat(56),
        };
      }
      return {
        pubKeyHash: "d".repeat(56),
        scriptHash: "",
        stakeCredentialHash: "",
        stakeScriptCredentialHash: "",
      };
    });

    const res = createMockResponse();
    await handler(makeRequest({ txHash, network: "0" }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      txHash,
      candidates: [
        {
          address: scriptAddress,
          scriptHash,
          stakeCredentialHash: "2".repeat(56),
          scriptJson: {
            type: "atLeast",
            required: 2,
            scripts: [
              { type: "sig", keyHash: "b".repeat(56) },
              { type: "sig", keyHash: "c".repeat(56) },
            ],
          },
        },
      ],
      truncated: false,
    });
    // The script address appears in both inputs and outputs but must be
    // resolved only once.
    expect(providerGetMock).toHaveBeenCalledTimes(2);
  });

  it("skips scripts the provider cannot resolve", async () => {
    (providerGetMock as any).mockImplementation(async (path: string) => {
      if (path === `/txs/${txHash}/utxos`) {
        return { inputs: [], outputs: [{ address: scriptAddress }] };
      }
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- Exercise the provider's actual non-Error rejection shape, including identity checks.
      throw {
        response: { data: { error: "Not Found", status_code: 404 } },
      };
    });
    deserializeAddressMock.mockReturnValue({
      pubKeyHash: "",
      scriptHash,
      stakeCredentialHash: "",
      stakeScriptCredentialHash: "",
    });

    const res = createMockResponse();
    await handler(makeRequest({ txHash, network: "1" }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ txHash, candidates: [], truncated: false });
  });

  it("returns empty candidates when the transaction is unknown", async () => {
    (providerGetMock as any).mockRejectedValue({
      response: { data: { error: "Not Found", status_code: 404 } },
    });

    const res = createMockResponse();
    await handler(makeRequest({ txHash, network: "0" }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ txHash, candidates: [], truncated: false });
  });

  describe("a transaction with many script addresses", () => {
    // Address i is a script address with hash `hashOf(i)`; the tx pays them
    // all, so every one is a lookup candidate.
    const hashOf = (i: number) => i.toString(16).padStart(56, "0");
    const addressOf = (i: number) => `addr_test1script${i}`;
    const scriptJsonOf = (i: number) => ({ type: "sig", keyHash: hashOf(i) });

    function txWithScripts(count: number, lookupDelayMs = 0) {
      let inFlight = 0;
      const stats = { maxInFlight: 0 };
      (providerGetMock as any).mockImplementation(async (path: string) => {
        if (path === `/txs/${txHash}/utxos`) {
          return {
            inputs: [],
            outputs: Array.from({ length: count }, (_, i) => ({ address: addressOf(i) })),
          };
        }
        const i = parseInt(path.split("/")[2]!, 16);
        inFlight++;
        stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, lookupDelayMs));
        inFlight--;
        return { json: scriptJsonOf(i) };
      });
      deserializeAddressMock.mockImplementation((address) => ({
        pubKeyHash: "",
        scriptHash: hashOf(Number((address as string).slice("addr_test1script".length))),
        stakeCredentialHash: "",
        stakeScriptCredentialHash: "",
      }));
      return stats;
    }

    const scriptLookups = () =>
      providerGetMock.mock.calls.filter(([path]) => (path as string).startsWith("/scripts/"));

    it("looks up at most MAX_SCRIPT_LOOKUPS scripts, the first ones in the tx, and says it stopped", async () => {
      txWithScripts(300);

      const res = createMockResponse();
      await handler(makeRequest({ txHash, network: "0" }), res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(scriptLookups()).toHaveLength(MAX_SCRIPT_LOOKUPS);
      const body = (res.json as jest.Mock).mock.calls[0]![0] as {
        candidates: { address: string; scriptJson: unknown }[];
        truncated: boolean;
      };
      expect(body.truncated).toBe(true);
      expect(body.candidates.map((c) => c.address)).toEqual(
        Array.from({ length: MAX_SCRIPT_LOOKUPS }, (_, i) => addressOf(i)),
      );
      expect(body.candidates[3]!.scriptJson).toEqual(scriptJsonOf(3));
    });

    it("counts only distinct script hashes toward the cap, and stops scanning once past it", async () => {
      txWithScripts(0);
      // Key addresses and repeats of one script come first; neither may use
      // up a lookup slot.
      const outputs = [
        ...Array.from({ length: 20 }, (_, i) => ({ address: `addr_test1key${i}` })),
        // Distinct addresses ("…script0", "…script00", …) that share script 0,
        // like one script with several stake credentials.
        ...Array.from({ length: 20 }, (_, k) => ({ address: addressOf(0) + "0".repeat(k) })),
        ...Array.from({ length: 300 }, (_, i) => ({ address: addressOf(i + 1) })),
      ];
      const base = providerGetMock.getMockImplementation() as (path: string) => Promise<unknown>;
      (providerGetMock as any).mockImplementation(async (path: string) =>
        path === `/txs/${txHash}/utxos` ? { inputs: [], outputs } : base(path),
      );
      const scriptOf = deserializeAddressMock.getMockImplementation() as (a: string) => unknown;
      deserializeAddressMock.mockImplementation((address) =>
        (address as string).startsWith("addr_test1key")
          ? { pubKeyHash: "d".repeat(56), scriptHash: "", stakeCredentialHash: "", stakeScriptCredentialHash: "" }
          : scriptOf(address as string),
      );

      const res = createMockResponse();
      await handler(makeRequest({ txHash, network: "0" }), res);

      expect(scriptLookups().map(([path]) => path)).toEqual(
        Array.from({ length: MAX_SCRIPT_LOOKUPS }, (_, i) => `/scripts/${hashOf(i)}/json`),
      );
      const body = (res.json as jest.Mock).mock.calls[0]![0] as { truncated: boolean };
      expect(body.truncated).toBe(true);
      // 20 keys + 20 addresses of script 0 + scripts 1..MAX (one past the
      // cap, to know it was truncated), then stop: the other ~290 outputs are
      // never parsed.
      expect(deserializeAddressMock).toHaveBeenCalledTimes(40 + MAX_SCRIPT_LOOKUPS);
    });

    it("is not truncated when the tx holds exactly MAX_SCRIPT_LOOKUPS scripts", async () => {
      txWithScripts(MAX_SCRIPT_LOOKUPS);

      const res = createMockResponse();
      await handler(makeRequest({ txHash, network: "0" }), res);

      const body = (res.json as jest.Mock).mock.calls[0]![0] as {
        candidates: unknown[];
        truncated: boolean;
      };
      expect(body.truncated).toBe(false);
      expect(body.candidates).toHaveLength(MAX_SCRIPT_LOOKUPS);
    });

    it("runs the script lookups together and keeps the tx order in the answer", async () => {
      const stats = txWithScripts(4, 20);
      // Make the first lookup the slowest: order must come from the tx, not
      // from which provider call answered first.
      const base = providerGetMock.getMockImplementation() as (path: string) => Promise<unknown>;
      (providerGetMock as any).mockImplementation(async (path: string) => {
        const result = await base(path);
        if (path === `/scripts/${hashOf(0)}/json`) {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        return result;
      });

      const res = createMockResponse();
      await handler(makeRequest({ txHash, network: "0" }), res);

      expect(stats.maxInFlight).toBe(4);
      const body = (res.json as jest.Mock).mock.calls[0]![0] as {
        candidates: { address: string }[];
      };
      expect(body.candidates.map((c) => c.address)).toEqual([0, 1, 2, 3].map(addressOf));
    });

    it("still fails with a 500, not a partial answer, when a lookup errors for another reason", async () => {
      txWithScripts(3);
      const base = providerGetMock.getMockImplementation() as (path: string) => Promise<unknown>;
      (providerGetMock as any).mockImplementation(async (path: string) => {
        if (path === `/scripts/${hashOf(1)}/json`) throw new Error("upstream 502");
        return base(path);
      });
      const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});

      const res = createMockResponse();
      await handler(makeRequest({ txHash, network: "0" }), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: "Internal Server Error" });
      consoleError.mockRestore();
    });
  });
});
