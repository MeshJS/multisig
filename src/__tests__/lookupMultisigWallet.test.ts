import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => boolean>();
const providerGetMock = jest.fn<() => Promise<unknown>>();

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
    fetchRegistrations: providerGetMock,
  }),
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

let resetLabel1854Cache: () => void;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/lookupMultisigWallet"));
  ({ resetLabel1854Cache } = await import("../lib/server/label1854Index"));
});

beforeEach(() => {
  jest.clearAllMocks();
  // The label sweep is cached per server instance; each test starts cold.
  resetLabel1854Cache();
  applyRateLimitMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
});

describe("lookupMultisigWallet API", () => {
  it("returns an empty result when metadata label 1854 is not found", async () => {
    providerGetMock.mockResolvedValue([]);
    const req = {
      method: "GET",
      headers: {},
      query: {
        pubKeyHashes: "0123456789abcdef0123456789abcdef0123456789abcdef01234567",
        network: "0",
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it("filters by participant hash", async () => {
    const targetHash =
      "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    const otherHash =
      "fedcba9876543210fedcba9876543210fedcba9876543210fedcba98";
    const matching = {
      tx_hash: "a".repeat(64),
      json_metadata: {
        types: [0],
        name: "Match",
        participants: { [targetHash]: { name: "Alice" } },
      },
    };
    const nonMatching = {
      tx_hash: "b".repeat(64),
      json_metadata: {
        types: [0],
        participants: { [otherHash]: { name: "Bob" } },
      },
    };
    providerGetMock.mockResolvedValueOnce([...Array.from({ length: 100 }, () => nonMatching), matching]);

    const req = {
      method: "GET",
      headers: {},
      query: { pubKeyHashes: targetHash, network: "0" },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(providerGetMock).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([matching]);
  });

  it("does one discovery read per cold lookup", async () => {
    providerGetMock.mockResolvedValueOnce([]);
    const req = {
      method: "GET",
      headers: {},
      query: {
        pubKeyHashes: "0123456789abcdef0123456789abcdef0123456789abcdef01234567",
        network: "1",
      },
    } as unknown as NextApiRequest;
    const res = createMockResponse();

    await handler(req, res);

    expect(providerGetMock).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([]);
  });
  it("serves concurrent lookups for different signers from one label sweep", async () => {
    const alice = "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    const bob = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba98";
    const aliceWallet = {
      tx_hash: "a".repeat(64),
      json_metadata: { participants: { [alice]: {} } },
    };
    const bobWallet = {
      tx_hash: "b".repeat(64),
      json_metadata: { participants: { [bob]: {} } },
    };
    const filler = {
      tx_hash: "c".repeat(64),
      json_metadata: { participants: { ["9".repeat(56)]: {} } },
    };
    providerGetMock.mockResolvedValue([aliceWallet, ...Array.from({ length: 199 }, () => filler), bobWallet]);

    const lookup = async (pubKeyHashes: string) => {
      const res = createMockResponse();
      await handler(
        {
          method: "GET",
          headers: {},
          query: { pubKeyHashes, network: "0" },
        } as unknown as NextApiRequest,
        res,
      );
      return res;
    };

    const [forAlice, forBob, forBoth] = await Promise.all([
      lookup(alice),
      lookup(bob),
      lookup(`${alice},${bob}`),
    ]);

    expect(providerGetMock).toHaveBeenCalledTimes(1);
    expect(forAlice.json).toHaveBeenCalledWith([aliceWallet]);
    expect(forBob.json).toHaveBeenCalledWith([bobWallet]);
    expect(forBoth.json).toHaveBeenCalledWith([aliceWallet, bobWallet]);

    // A later lookup within the TTL costs no upstream calls at all.
    const again = await lookup(bob);
    expect(providerGetMock).toHaveBeenCalledTimes(1);
    expect(again.json).toHaveBeenCalledWith([bobWallet]);
  });

  it("skips other metadata using the same label", async () => {
    const targetHash =
      "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    const matching = {
      tx_hash: "a".repeat(64),
      json_metadata: { participants: { [targetHash]: {} } },
    };
    providerGetMock.mockResolvedValueOnce([matching, { json_metadata: {} }]);

    const res = createMockResponse();
    await handler(
      {
        method: "GET",
        headers: {},
        query: { pubKeyHashes: targetHash, network: "0" },
      } as unknown as NextApiRequest,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith([matching]);
  });

  it("returns 500 and does not cache when Koios fails", async () => {
    const targetHash =
      "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    providerGetMock
      .mockRejectedValueOnce(new Error("Koios 500"))
      .mockResolvedValueOnce([]);
    const req = {
      method: "GET",
      headers: {},
      query: { pubKeyHashes: targetHash, network: "0" },
    } as unknown as NextApiRequest;

    const failed = createMockResponse();
    await handler(req, failed);
    expect(failed.status).toHaveBeenCalledWith(500);

    const retried = createMockResponse();
    await handler(req, retried);
    expect(providerGetMock).toHaveBeenCalledTimes(2);
    expect(retried.status).toHaveBeenCalledWith(200);
    expect(retried.json).toHaveBeenCalledWith([]);
  });
  it("lets HTTP caches keep an answer only for what is left of the server TTL", async () => {
    const targetHash =
      "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    providerGetMock.mockResolvedValue([]);
    const req = {
      method: "GET",
      headers: {},
      query: { pubKeyHashes: targetHash, network: "0" },
    } as unknown as NextApiRequest;
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const fresh = createMockResponse();
      await handler(req, fresh);
      expect(fresh.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "public, max-age=60, stale-while-revalidate=120",
      );

      nowSpy.mockReturnValue(1_000_000 + 45_000);
      const later = createMockResponse();
      await handler(req, later);
      expect(later.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "public, max-age=15, stale-while-revalidate=120",
      );
    } finally {
      nowSpy.mockRestore();
    }
  });
});
