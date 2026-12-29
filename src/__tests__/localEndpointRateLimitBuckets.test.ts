import { describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";

// /api/local/og, /api/local/proxy and /api/v1/import/summon each have their
// own per-IP limit (10, 20 and 10 a minute in production). They used to count
// against one shared key — the bare client IP — so traffic on one endpoint
// spent the others' budget. One landing-page load fetches OpenGraph data for
// three dApp cards and up to six proxied images: nine hits on that one
// counter, which left /api/local/og a single request for a reload within the
// minute. These tests use the real in-memory limiter (not a mock) and pin
// down that each endpoint now counts only its own requests.
//
// Every request below is rejected by validation right after the rate-limit
// check (no `url`/`src`, or no body), so a 400 means "passed the limiter"
// and a 429 means "rate limited" — no network or database is touched.

jest.mock("@/server/db", () => ({ db: {} }));
// summon runs the CORS middleware first; it is not what is under test.
jest.mock("@/lib/cors", () => ({
  cors: jest.fn(async () => undefined),
  addCorsCacheBustingHeaders: jest.fn(),
}));

import ogHandler from "@/pages/api/local/og";
import proxyHandler from "@/pages/api/local/proxy";
import summonHandler from "@/pages/api/v1/import/summon";

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown;

function makeRes() {
  const res = {
    statusCode: 200,
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn(() => res),
    send: jest.fn(() => res),
    end: jest.fn(() => res),
    setHeader: jest.fn(() => res),
  };
  return res;
}

// A fresh address per test, so the module-level limiter state of one test
// cannot leak into the next.
let ipCounter = 0;
const freshIp = () => `198.51.100.${++ipCounter}`;

async function call(
  handler: Handler,
  ip: string,
  method: "GET" | "POST",
): Promise<number> {
  const req = {
    method,
    headers: { "x-forwarded-for": ip },
    query: {},
    body: null,
  } as unknown as NextApiRequest;
  const res = makeRes();
  await handler(req, res as unknown as NextApiResponse);
  return res.statusCode;
}

const og = (ip: string) => call(ogHandler, ip, "GET");
const proxy = (ip: string) => call(proxyHandler, ip, "GET");
const summon = (ip: string) => call(summonHandler, ip, "POST");

async function repeat(n: number, fn: () => Promise<number>): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < n; i++) statuses.push(await fn());
  return statuses;
}

describe("per-endpoint rate-limit buckets for the dApp card and summon endpoints", () => {
  it("a reloaded landing page still gets all three dApp cards' metadata", async () => {
    const ip = freshIp();
    // First load: 3 og lookups, then up to 6 proxied images.
    expect(await repeat(3, () => og(ip))).toEqual([400, 400, 400]);
    expect(await repeat(6, () => proxy(ip))).toEqual(Array(6).fill(400));
    // Reload within the minute: the og lookups go out again (the response is
    // only CDN-cacheable). With a shared counter the last two were 429s.
    expect(await repeat(3, () => og(ip))).toEqual([400, 400, 400]);
  });

  it("image traffic does not exhaust the OpenGraph budget", async () => {
    const ip = freshIp();
    expect(await repeat(20, () => proxy(ip))).toEqual(Array(20).fill(400));
    expect(await og(ip)).toBe(400);
  });

  it("dApp card traffic does not rate-limit a wallet import from the same address", async () => {
    const ip = freshIp();
    await repeat(10, () => og(ip));
    await repeat(20, () => proxy(ip));
    expect(await summon(ip)).toBe(400);
  });

  it("each endpoint still enforces its own limit", async () => {
    const ogIp = freshIp();
    expect(await repeat(10, () => og(ogIp))).toEqual(Array(10).fill(400));
    expect(await og(ogIp)).toBe(429);

    const proxyIp = freshIp();
    expect(await repeat(20, () => proxy(proxyIp))).toEqual(Array(20).fill(400));
    expect(await proxy(proxyIp)).toBe(429);

    const summonIp = freshIp();
    expect(await repeat(10, () => summon(summonIp))).toEqual(Array(10).fill(400));
    expect(await summon(summonIp)).toBe(429);
  });

  it("limits are per client address", async () => {
    const busy = freshIp();
    await repeat(11, () => og(busy));
    expect(await og(busy)).toBe(429);
    expect(await og(freshIp())).toBe(400);
  });
});
