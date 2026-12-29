import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";

// GET /api/v1/getNonce must key the nonce by the same address form that
// authSigner and wallet-session look it up by. Both normalize hex CIP-30
// addresses to bech32, so getNonce has to as well — otherwise a hex caller's
// nonce is stored under a key nobody ever reads. It is also unauthenticated,
// so it must only ever write rows for real Cardano addresses.

const nonceFindFirstMock: jest.Mock = jest.fn();
const nonceCreateMock: jest.Mock = jest.fn();
const nonceUpdateMock: jest.Mock = jest.fn();
const userFindUniqueMock: jest.Mock = jest.fn(async () => null);

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: jest.fn(),
  cors: jest.fn(async () => undefined),
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: () => true,
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {
    user: { findUnique: userFindUniqueMock },
    nonce: {
      findFirst: nonceFindFirstMock,
      create: nonceCreateMock,
      update: nonceUpdateMock,
    },
  },
}));

// Real addresses, not look-alikes: getNonce now refuses anything that does
// not decode as a Cardano address, so the fixtures have to be the real thing.
const ADDRESS =
  "addr_test1qz424242424242424242424242424242424242424242424mhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwasmdp8x6";
const MAINNET_ADDRESS =
  "addr1qx424242424242424242424242424242424242424242424mhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwascmu829";
const STAKE_ADDRESS =
  "stake_test1uzamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwc40u6yl";
// The same testnet base address as raw header + key hashes, the way some
// CIP-30 wallets return it.
const HEX_ADDRESS = "00" + "aa".repeat(28) + "bb".repeat(28);

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>;

const getRequest = (query: Record<string, unknown>): NextApiRequest =>
  ({ method: "GET", query, headers: {} } as unknown as NextApiRequest);

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/getNonce"));
});

beforeEach(() => {
  jest.clearAllMocks();
  (nonceFindFirstMock as any).mockResolvedValue(null);
  (nonceCreateMock as any).mockResolvedValue({});
  (nonceUpdateMock as any).mockResolvedValue({});
});

describe("GET /api/v1/getNonce", () => {
  it("answers 400 without an address", async () => {
    const res = createMockResponse();
    await handler(getRequest({}), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("stores a hex address's nonce under its bech32 form", async () => {
    const res = createMockResponse();
    await handler(getRequest({ address: HEX_ADDRESS }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(nonceFindFirstMock).toHaveBeenCalledWith({ where: { address: ADDRESS } });
    expect(nonceCreateMock).toHaveBeenCalledWith({
      data: { address: ADDRESS, value: expect.stringMatching(/^[0-9a-f]{32}$/) },
    });
  });

  it("rotates the value of an existing nonce instead of reusing it", async () => {
    (nonceFindFirstMock as any).mockResolvedValue({ id: "n1", value: "old" });
    const res = createMockResponse();
    await handler(getRequest({ address: ADDRESS }), res);

    const update = (nonceUpdateMock.mock.calls[0]?.[0] ?? {}) as {
      where?: unknown;
      data?: { value?: string };
    };
    expect(update.where).toEqual({ id: "n1" });
    expect(update.data?.value).toMatch(/^[0-9a-f]{32}$/);
    expect(update.data?.value).not.toBe("old");
    expect(res.json).toHaveBeenCalledWith({ nonce: update.data?.value });
  });

  it.each([
    ["payment", ADDRESS],
    ["mainnet payment", MAINNET_ADDRESS],
    ["stake", STAKE_ADDRESS],
  ])("issues a nonce for a %s address", async (_kind, address) => {
    const res = createMockResponse();
    await handler(getRequest({ address }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(nonceCreateMock).toHaveBeenCalledWith({
      data: { address, value: expect.stringMatching(/^[0-9a-f]{32}$/) },
    });
  });

  // The Nonce table is shared with the wallet-export flow, whose rows are
  // keyed "export:{walletId}:{address}". An unauthenticated caller must not
  // be able to create or rotate rows under keys like that, nor under junk.
  it.each([
    ["an export-flow key", `export:wallet-1:${ADDRESS}`],
    ["a typo'd address (bad checksum)", ADDRESS.slice(0, -1) + "q"],
    // Checksum-valid, but the prefix lies about the payload: a testnet base
    // address dressed as a stake address, and as a mainnet address.
    [
      "a base-address payload under a stake_test prefix",
      "stake_test1qz424242424242424242424242424242424242424242424mhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwas8m5acw",
    ],
    [
      "a testnet payload under the mainnet prefix",
      "addr1qz424242424242424242424242424242424242424242424mhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwasfd4qcc",
    ],
    ["a bech32 id that is not an address", "pool1zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zdqn7r6"],
    ["arbitrary text", "hello"],
    ["hex that is not address bytes", "ab".repeat(10)],
    ["an oversized value", "addr_test1" + "q".repeat(5000)],
  ])("answers 400 and writes nothing for %s", async (_kind, address) => {
    const res = createMockResponse();
    await handler(getRequest({ address }), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(userFindUniqueMock).not.toHaveBeenCalled();
    expect(nonceFindFirstMock).not.toHaveBeenCalled();
    expect(nonceCreateMock).not.toHaveBeenCalled();
    expect(nonceUpdateMock).not.toHaveBeenCalled();
  });

  it("answers 400 for a repeated address param", async () => {
    const res = createMockResponse();
    await handler(getRequest({ address: [ADDRESS, ADDRESS] }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(nonceCreateMock).not.toHaveBeenCalled();
  });
});
