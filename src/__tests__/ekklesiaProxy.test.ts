import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";

jest.mock("@/env", () => ({
  env: { EKKLESIA_API_BASE: "https://ekklesia.example/api" },
}));

import handler, { EKKLESIA_PROXY_RATE_LIMIT } from "@/pages/api/ekklesia/[...path]";
import {
  EKKLESIA_UPSTREAM_TIMEOUT_MS,
  MAX_EKKLESIA_RESPONSE_BYTES,
  buildUpstreamUrl,
  rewriteSetCookie,
  upstreamCookieHeader,
} from "@/lib/ekklesia/proxy";

const BASE = "https://ekklesia.example/api";

function mockRes() {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, unknown>,
    body: undefined as unknown,
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    setHeader: jest.fn((name: string, value: unknown) => {
      res.headers[name.toLowerCase()] = value;
      return res;
    }),
    json: jest.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
    send: jest.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
  };
  return res;
}

async function call(req: Partial<NextApiRequest>) {
  const res = mockRes();
  await handler(
    { method: "GET", headers: {}, query: {}, ...req } as NextApiRequest,
    res as unknown as NextApiResponse,
  );
  return res;
}

let fetchMock: jest.SpiedFunction<typeof fetch>;

beforeEach(() => {
  fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
});

afterEach(() => {
  jest.restoreAllMocks();
});

function upstreamRequest() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, headers: (init.headers ?? {}) as Record<string, string> };
}

describe("Ekklesia proxy: our own cookies never leave the origin", () => {
  it("forwards only namespaced Ekklesia cookies, with the namespace removed", async () => {
    await call({
      query: { path: ["v1", "session"] },
      headers: {
        cookie:
          "mesh_wallet_session=our-jwt; next-auth.session-token=our-session; ekklesia_jwt=their-jwt",
      },
    });
    const { headers } = upstreamRequest();
    expect(headers.Cookie).toBe("jwt=their-jwt");
  });

  it("sends no Cookie header when the browser holds no Ekklesia cookie", async () => {
    await call({
      query: { path: ["v1", "ballots"] },
      headers: { cookie: "mesh_wallet_session=our-jwt; __Secure-next-auth.session-token=x" },
    });
    const { headers } = upstreamRequest();
    expect(headers).not.toHaveProperty("Cookie");
  });

  it("still forwards the caller's Ekklesia bearer token", async () => {
    await call({
      query: { path: ["v1", "votes", "b1", "mine"] },
      headers: { authorization: "Bearer ekklesia-token" },
    });
    expect(upstreamRequest().headers.Authorization).toBe("Bearer ekklesia-token");
  });

  it("namespaces Ekklesia's Set-Cookie and scopes it to the proxy path", async () => {
    const upstreamHeaders = new Headers({ "content-type": "application/json" });
    upstreamHeaders.append(
      "set-cookie",
      "jwt=abc.def; Path=/; Domain=ekklesia.example; HttpOnly; Secure; SameSite=Lax; Max-Age=3600",
    );
    upstreamHeaders.append("set-cookie", "mesh_wallet_session=hijack; Path=/");
    fetchMock.mockResolvedValue(new Response("{}", { status: 200, headers: upstreamHeaders }));

    const res = await call({ method: "PUT", query: { path: ["v0", "session"] }, body: {} });

    expect(res.headers["set-cookie"]).toEqual([
      "ekklesia_jwt=abc.def; Secure; SameSite=Lax; Max-Age=3600; HttpOnly; Path=/api/ekklesia",
      // An upstream cookie named like ours can no longer overwrite it.
      "ekklesia_mesh_wallet_session=hijack; HttpOnly; Path=/api/ekklesia",
    ]);
  });

  it("caps how many cookies upstream can set, so it cannot evict ours", async () => {
    const upstreamHeaders = new Headers();
    for (let i = 0; i < 50; i++) upstreamHeaders.append("set-cookie", `c${i}=x`);
    fetchMock.mockResolvedValue(new Response("{}", { status: 200, headers: upstreamHeaders }));

    const res = await call({ query: { path: ["v1", "ballots"] } });
    expect(res.headers["set-cookie"]).toHaveLength(5);
  });

  it("round-trips: a cookie Ekklesia sets comes back to Ekklesia under its own name", async () => {
    const upstreamHeaders = new Headers();
    upstreamHeaders.append(
      "set-cookie",
      "jwt=tok; Expires=Wed, 28 Oct 2026 10:00:00 GMT; Path=/; SameSite=None; Secure",
    );
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200, headers: upstreamHeaders }));
    const login = await call({ method: "PUT", query: { path: ["v0", "session"] }, body: {} });

    const [stored] = login.headers["set-cookie"] as string[];
    // The comma inside Expires survives the rewrite.
    expect(stored).toBe(
      "ekklesia_jwt=tok; Expires=Wed, 28 Oct 2026 10:00:00 GMT; SameSite=None; Secure; HttpOnly; Path=/api/ekklesia",
    );

    // What the browser would send back on the next proxied request.
    const browserCookie = `mesh_wallet_session=ours; ${stored!.split(";")[0]}`;
    await call({ query: { path: ["v1", "ballots"] }, headers: { cookie: browserCookie } });
    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Cookie).toBe("jwt=tok");
  });
});

describe("Ekklesia proxy: requests stay under the configured base path", () => {
  it("forwards a normal path and query string", async () => {
    await call({ query: { path: ["v1", "ballots", "6a15"], page: "2", tag: ["a", "b"] } });
    expect(upstreamRequest().url).toBe(`${BASE}/v1/ballots/6a15?page=2&tag=a&tag=b`);
  });

  it.each([
    [[".."]],
    [["v1", "..", "..", "admin"]],
    [["."]],
    [["v1", ""]],
    [["v1", "../../admin"]],
    [["v1", "..\\admin"]],
    [[]],
  ])("rejects %j with 400 and never calls upstream", async (path) => {
    const res = await call({ query: { path } });
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("encodes segments rather than letting them restructure the URL", () => {
    const url = buildUpstreamUrl(BASE, ["v1", "a?b#c", "%2e%2e"], new URLSearchParams());
    expect(url?.toString()).toBe(`${BASE}/v1/a%3Fb%23c/%252e%252e`);
  });

  it("tolerates a trailing slash on the configured base", () => {
    const url = buildUpstreamUrl(`${BASE}/`, ["v1", "ballots"], new URLSearchParams());
    expect(url?.toString()).toBe(`${BASE}/v1/ballots`);
  });
});

describe("cookie helpers", () => {
  it("ignores malformed and bare-prefix cookie pairs", () => {
    expect(upstreamCookieHeader("ekklesia_=x; garbage; =y; ekklesia_a=1=2")).toBe("a=1=2");
    expect(upstreamCookieHeader(undefined)).toBeNull();
    expect(upstreamCookieHeader("")).toBeNull();
  });

  it("drops a Set-Cookie with no name", () => {
    expect(rewriteSetCookie("=value; Path=/")).toBeNull();
    expect(rewriteSetCookie("novalue")).toBeNull();
  });
});

// The route needs no account and relays every method to Ekklesia from our
// server, so each client IP gets a fixed budget per minute. The limiter is
// in-memory and keyed by IP, so each test uses its own address.
describe("Ekklesia proxy: rate limit", () => {
  const fromIp = (ip: string) =>
    call({
      query: { path: ["v1", "ballots"] },
      headers: { "x-forwarded-for": ip },
    });

  beforeEach(() => {
    // A fresh Response per call: a body can only be read once.
    fetchMock.mockImplementation(
      async () => new Response("{}", { status: 200 }),
    );
  });

  it("relays up to the budget, then answers 429 without calling Ekklesia", async () => {
    const ip = "198.51.100.20";
    for (let i = 0; i < EKKLESIA_PROXY_RATE_LIMIT; i++) {
      expect((await fromIp(ip)).statusCode).toBe(200);
    }
    expect(fetchMock).toHaveBeenCalledTimes(EKKLESIA_PROXY_RATE_LIMIT);

    const res = await fromIp(ip);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.headers["x-ratelimit-limit"]).toBe(String(EKKLESIA_PROXY_RATE_LIMIT));
    expect(res.body).toMatchObject({ error: "Too many requests" });
    expect(fetchMock).toHaveBeenCalledTimes(EKKLESIA_PROXY_RATE_LIMIT);
  });

  it("budgets each client separately", async () => {
    for (let i = 0; i < EKKLESIA_PROXY_RATE_LIMIT; i++) {
      await fromIp("198.51.100.21");
    }
    expect((await fromIp("198.51.100.22")).statusCode).toBe(200);
  });

  it("counts requests the proxy refuses, so path probing is not free", async () => {
    const ip = "198.51.100.23";
    for (let i = 0; i < EKKLESIA_PROXY_RATE_LIMIT; i++) {
      const res = await call({
        query: { path: ["..", "admin"] },
        headers: { "x-forwarded-for": ip },
      });
      expect(res.statusCode).toBe(400);
    }
    expect((await fromIp(ip)).statusCode).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// A down or slow Ekklesia must cost us one bounded call, not a function held
// open until the platform kills it, and its failures must not describe our
// network to the caller. Each test uses its own IP so the limiter stays out
// of the way.
describe("Ekklesia proxy: upstream deadline, size cap and error bodies", () => {
  const callFrom = (ip: string, req: Partial<NextApiRequest> = {}) =>
    call({
      query: { path: ["v1", "ballots"] },
      headers: { "x-forwarded-for": ip },
      ...req,
    });

  /** A fetch that never answers until the proxy aborts it. */
  function hangUntilAborted() {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("This operation was aborted", "AbortError")),
          );
        }),
    );
  }

  beforeEach(() => {
    // The handler logs every upstream failure; keep the test output readable.
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("clears its deadline once upstream has answered", async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    const res = await callFrom("198.51.100.36");
    expect(res.statusCode).toBe(200);
    // A leaked timer would abort nothing useful but keep the function alive.
    expect(jest.getTimerCount()).toBe(0);
  });

  it("gives upstream a deadline and answers 504 when it is missed", async () => {
    jest.useFakeTimers();
    hangUntilAborted();

    const pending = callFrom("198.51.100.30");
    await jest.advanceTimersByTimeAsync(EKKLESIA_UPSTREAM_TIMEOUT_MS);
    const res = await pending;

    expect(res.statusCode).toBe(504);
    expect(res.body).toEqual({ error: "Ekklesia did not respond in time" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal?.aborted).toBe(true);
  });

  it("keeps the deadline running while the body streams", async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation(async (_url, init) => {
      // Headers arrive at once, then the body stalls after its first chunk.
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"partial":'));
          init?.signal?.addEventListener("abort", () =>
            c.error(new DOMException("This operation was aborted", "AbortError")),
          );
        },
      });
      const headers = new Headers({ "content-type": "application/json" });
      headers.append("set-cookie", "jwt=abc; Path=/");
      return new Response(body, { status: 200, headers });
    });

    const pending = callFrom("198.51.100.31");
    await jest.advanceTimersByTimeAsync(EKKLESIA_UPSTREAM_TIMEOUT_MS);
    const res = await pending;

    expect(res.statusCode).toBe(504);
    // The half-read response must not hand the browser Ekklesia's cookie.
    expect(res.headers).not.toHaveProperty("set-cookie");
  });

  it("refuses a body whose declared length is over the cap without reading it", async () => {
    fetchMock.mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: { "content-length": String(MAX_EKKLESIA_RESPONSE_BYTES + 1) },
      }),
    );
    const res = await callFrom("198.51.100.32");
    expect(res.statusCode).toBe(502);
    expect(res.body).toEqual({ error: "Ekklesia response too large" });
  });

  it("stops reading an undeclared body once it passes the cap", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(chunk);
      },
    });
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

    const res = await callFrom("198.51.100.33");

    expect(res.statusCode).toBe(502);
    expect(res.body).toEqual({ error: "Ekklesia response too large" });
    // Endless upstream, bounded read: one chunk past the 4 MiB cap, plus the
    // stream's own read-ahead.
    expect(pulled).toBeLessThanOrEqual(MAX_EKKLESIA_RESPONSE_BYTES / chunk.byteLength + 2);
  });

  it("relays a body right at the cap, and upstream error statuses as they are", async () => {
    const atCap = "x".repeat(MAX_EKKLESIA_RESPONSE_BYTES);
    fetchMock.mockResolvedValueOnce(new Response(atCap, { status: 200 }));
    const ok = await callFrom("198.51.100.34");
    expect(ok.statusCode).toBe(200);
    expect((ok.body as string).length).toBe(MAX_EKKLESIA_RESPONSE_BYTES);

    // The vote flow reads Ekklesia's own 4xx message, so those still pass through.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Ballot closed" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    const conflict = await callFrom("198.51.100.34");
    expect(conflict.statusCode).toBe(409);
    expect(conflict.headers["content-type"]).toBe("application/json");
    expect(conflict.body).toBe(JSON.stringify({ message: "Ballot closed" }));
  });

  it("answers a network failure with 502 and keeps the cause out of the body", async () => {
    fetchMock.mockRejectedValue(new TypeError("getaddrinfo ENOTFOUND ekklesia.internal"));

    const res = await callFrom("198.51.100.35");

    expect(res.statusCode).toBe(502);
    expect(res.body).toEqual({ error: "Ekklesia proxy failed" });
    expect(JSON.stringify(res.body)).not.toContain("ENOTFOUND");
  });
});
