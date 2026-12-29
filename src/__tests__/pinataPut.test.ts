import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";

// POST /api/pinata-storage/put is what the DRep register/update forms and the
// rationale editor pin their anchor documents through. Pinata failures
// describe the project's Pinata account, not the caller, so they must not
// come back as the caller's 401/429 or carry Pinata's raw error text.

const getWalletSessionFromReqMock: jest.Mock = jest.fn();
const verifyJwtMock: jest.Mock = jest.fn();
const pinJsonLdMock: jest.Mock = jest.fn();

class FakePinataUploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: string,
  ) {
    super(message);
  }
}

jest.mock("@/lib/auth/walletSession", () => ({
  __esModule: true,
  getWalletSessionFromReq: getWalletSessionFromReqMock,
}));

jest.mock("@/lib/verifyJwt", () => ({
  __esModule: true,
  verifyJwt: verifyJwtMock,
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyRateLimit: () => true,
  enforceBodySize: () => true,
}));

jest.mock("@/lib/server/pinataUpload", () => ({
  __esModule: true,
  pinJsonLd: pinJsonLdMock,
  PinataUploadError: FakePinataUploadError,
  MAX_PIN_BYTES: 256 * 1024,
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/pinata-storage/put"));
});

beforeEach(() => {
  jest.clearAllMocks();
  getWalletSessionFromReqMock.mockReturnValue({ wallets: ["addr_test1signer"] });
  verifyJwtMock.mockReturnValue(null);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

function pinRequest(body: unknown = { pathname: "drep/alice.jsonld", value: "{}" }) {
  return {
    method: "POST",
    headers: {},
    cookies: {},
    query: {},
    body,
  } as unknown as NextApiRequest;
}

describe("POST /api/pinata-storage/put", () => {
  it("returns the pinned document's gateway URL", async () => {
    const pinned = { url: "https://gw/ipfs/bafy", cid: "bafy", id: "pin-1" };
    pinJsonLdMock.mockImplementation(async () => pinned);
    const res = createMockResponse();

    await handler(pinRequest(), res);

    expect(pinJsonLdMock).toHaveBeenCalledWith("drep/alice.jsonld", "{}");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(pinned);
  });

  it("requires a wallet session or bearer token before pinning", async () => {
    getWalletSessionFromReqMock.mockReturnValue(null);
    const res = createMockResponse();

    await handler(pinRequest(), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(pinJsonLdMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429, 500, 503])(
    "answers 502 for a Pinata %i, without Pinata's error text",
    async (pinataStatus) => {
      pinJsonLdMock.mockImplementation(async () => {
        throw new FakePinataUploadError(
          "Pinata upload failed",
          pinataStatus,
          '{"error":"token expired for account abc123"}',
        );
      });
      const res = createMockResponse();

      await handler(pinRequest(), res);

      expect(res.status).toHaveBeenCalledWith(502);
      expect(res.json).toHaveBeenCalledWith({ error: "Pinata upload failed" });
    },
  );

  it("keeps 413 for a document over the pin size cap", async () => {
    pinJsonLdMock.mockImplementation(async () => {
      throw new FakePinataUploadError("Document exceeds the 262144-byte pin limit", 413);
    });
    const res = createMockResponse();

    await handler(pinRequest(), res);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      error: "Document exceeds the 262144-byte pin limit",
    });
  });

  it("answers 500 without the exception text for an unexpected failure", async () => {
    pinJsonLdMock.mockImplementation(async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.7:443");
    });
    const res = createMockResponse();

    await handler(pinRequest(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal server error" });
  });
});
