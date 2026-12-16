import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { pinJsonDocument } from "@/lib/governance/pinDocument";
import { getFriendlyError } from "@/utils/errors";

// The DRep register/update forms turn this URL straight into a certificate
// anchor. They used to read `url` from any response, so a failed pin built a
// certificate with an `undefined` anchor URL. The helper must either return a
// URL or throw a message that says the upload is what failed.

const realFetch = global.fetch;

function respond(status: number, body: unknown) {
  global.fetch = jest.fn(async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  ) as unknown as typeof fetch;
}

afterEach(() => {
  global.fetch = realFetch;
});

describe("pinJsonDocument", () => {
  it("posts the pathname and exact value, and returns the pinned URL", async () => {
    const fetchMock = jest.fn(async () =>
      new Response(JSON.stringify({ url: "https://gw/ipfs/bafy", cid: "bafy" }), {
        status: 200,
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const value = JSON.stringify({ givenName: "Alice" }, null, 2);

    await expect(pinJsonDocument("drep/Alice.jsonld", value, "Metadata")).resolves.toBe(
      "https://gw/ipfs/bafy",
    );

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/pinata-storage/put");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ pathname: "drep/Alice.jsonld", value });
  });

  it("throws the route's error text for a failed pin instead of returning undefined", async () => {
    respond(502, { error: "Pinata upload failed" });

    await expect(pinJsonDocument("drep/a.jsonld", "{}", "Metadata")).rejects.toThrow(
      "Metadata upload failed: Pinata upload failed",
    );
  });

  it("tells a 401 caller to reconnect rather than repeating the route's wording", async () => {
    respond(401, { error: "Unauthorized - connect and authorize a wallet first" });

    await expect(pinJsonDocument("drep/a.jsonld", "{}", "Metadata")).rejects.toThrow(
      /Metadata upload failed: your wallet session is missing or expired/,
    );
  });

  it("names the upload rate limit in words getFriendlyError leaves alone", async () => {
    // applyRateLimit's real body; "Too many requests" would be toasted as
    // "The network is busy" by getFriendlyError.
    respond(429, { error: "Too many requests", retryAfterSeconds: 60 });

    const error = await pinJsonDocument("drep/a.jsonld", "{}", "Metadata").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(getFriendlyError(error)).toMatch(/^Metadata upload failed: too many uploads/);
  });

  it("falls back to the status for an unexpected failure with no error field", async () => {
    respond(500, {});

    await expect(pinJsonDocument("drep/a.jsonld", "{}", "Rationale")).rejects.toThrow(
      "Rationale upload failed: status 500",
    );
  });

  it("throws when a 200 carries no URL", async () => {
    respond(200, { cid: "bafy" });

    await expect(pinJsonDocument("drep/a.jsonld", "{}", "Metadata")).rejects.toThrow(
      "Metadata upload failed: no URL returned",
    );
  });

  it("reports a network failure as an upload failure", async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await expect(pinJsonDocument("drep/a.jsonld", "{}", "Metadata")).rejects.toThrow(
      /Metadata upload failed: network error/,
    );
  });
});
