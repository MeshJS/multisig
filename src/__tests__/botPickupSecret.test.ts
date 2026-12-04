import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextApiRequest, NextApiResponse } from "next";
import { createMockResponse } from "./apiTestUtils";

const addCorsHeadersMock = jest.fn<(res: NextApiResponse) => void>();
const corsMock = jest.fn<(req: NextApiRequest, res: NextApiResponse) => Promise<void>>();
const applyStrictRateLimitMock = jest.fn<(req: NextApiRequest, res: NextApiResponse, options?: unknown) => boolean>();

const findPendingBotMock: jest.Mock = jest.fn();
const updatePendingBotMock: jest.Mock = jest.fn();
const updateManyPendingBotMock: jest.Mock = jest.fn();
const findBotUserMock: jest.Mock = jest.fn();

const txClient = {
  pendingBot: {
    findUnique: findPendingBotMock,
    update: updatePendingBotMock,
    updateMany: updateManyPendingBotMock,
  },
  botUser: { findUnique: findBotUserMock },
};

// Models Prisma's interactive transaction closely enough to matter here:
// writes made inside a callback that throws are rolled back, so only writes
// from a callback that resolved count as committed.
let committedWrites: unknown[] = [];
async function runTransaction(fn: (tx: typeof txClient) => unknown) {
  const before = [...updatePendingBotMock.mock.calls, ...updateManyPendingBotMock.mock.calls].length;
  const result = await fn(txClient);
  const all = [...updatePendingBotMock.mock.calls, ...updateManyPendingBotMock.mock.calls];
  committedWrites.push(...all.slice(before).map((call) => call[0]));
  return result;
}

jest.mock("@/lib/cors", () => ({
  __esModule: true,
  addCorsCacheBustingHeaders: addCorsHeadersMock,
  cors: corsMock,
}));

jest.mock("@/lib/security/requestGuards", () => ({
  __esModule: true,
  applyStrictRateLimit: applyStrictRateLimitMock,
}));

jest.mock("@/server/db", () => ({
  __esModule: true,
  db: {
    $transaction: (fn: (tx: typeof txClient) => unknown) => runTransaction(fn),
  },
}));

let handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void | NextApiResponse>;

beforeAll(async () => {
  ({ default: handler } = await import("../pages/api/v1/botPickupSecret"));
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function pickupRequest(pendingBotId: unknown): NextApiRequest {
  return { method: "GET", headers: {}, query: { pendingBotId } } as unknown as NextApiRequest;
}

function claimedBot(overrides: Record<string, unknown> = {}) {
  return {
    id: "cpendingbot0000000000000001",
    status: "CLAIMED",
    pickedUp: false,
    secretCipher: "plain-secret",
    botKeyId: "botkey-1",
    paymentAddress: null,
    // Claim deadline 10 minutes ago: claimed, well inside the pickup window.
    expiresAt: new Date(Date.now() - 10 * MINUTE),
    ...overrides,
  };
}

async function pickup(...args: [pendingBotId?: unknown]) {
  // An explicit `undefined` must reach the handler as a missing id, so only
  // an omitted argument falls back to the default.
  const pendingBotId = args.length === 0 ? "cpendingbot0000000000000001" : args[0];
  const res = createMockResponse();
  await handler(pickupRequest(pendingBotId), res);
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  committedWrites = [];
  (updateManyPendingBotMock as any).mockResolvedValue({ count: 1 });
  applyStrictRateLimitMock.mockReturnValue(true);
  corsMock.mockResolvedValue(undefined);
  (updatePendingBotMock as any).mockResolvedValue({});
  (findBotUserMock as any).mockResolvedValue(null);
});

describe("GET /api/v1/botPickupSecret", () => {
  it("hands out the secret once and clears it from the row", async () => {
    (findPendingBotMock as any).mockResolvedValue(claimedBot());

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      botKeyId: "botkey-1",
      secret: "plain-secret",
      paymentAddress: null,
    });
    expect(committedWrites).toEqual([
      {
        where: { id: "cpendingbot0000000000000001", pickedUp: false, secretCipher: { not: null } },
        data: { pickedUp: true, secretCipher: null },
      },
    ]);
  });

  it("lets only one of two racing pickups return the secret", async () => {
    // Both requests read the row before either wrote; the second update finds
    // nothing left to claim.
    (findPendingBotMock as any).mockResolvedValue(claimedBot());
    (updateManyPendingBotMock as any).mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    const [first, second] = await Promise.all([pickup(), pickup()]);

    const statuses = [first, second].map((r) => (r.status as jest.Mock).mock.calls[0]?.[0]).sort();
    expect(statuses).toEqual([200, 410]);
    const bodies = JSON.stringify([first, second].map((r) => (r.json as jest.Mock).mock.calls));
    expect(bodies.split("plain-secret").length - 1).toBe(1);
  });

  it("still hands out the secret just inside the 24-hour pickup window", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ expiresAt: new Date(Date.now() - 23 * HOUR) }),
    );

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("refuses a secret left uncollected past the pickup window and discards it", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ expiresAt: new Date(Date.now() - 25 * HOUR) }),
    );

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "pickup_expired" }));
    // The secret must never be in the response body…
    expect(JSON.stringify((res.json as jest.Mock).mock.calls)).not.toContain("plain-secret");
    // …and the stale plaintext is wiped and the wipe is COMMITTED (a throw
    // after the update would roll it back). pickedUp is set so botRegister
    // stops treating the address as having a pending claimed bot.
    expect(committedWrites).toEqual([
      {
        where: { id: "cpendingbot0000000000000001" },
        data: { pickedUp: true, secretCipher: null },
      },
    ]);
  });

  it("keeps saying pickup_expired, not already_picked_up, on retries after the discard", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ pickedUp: true, secretCipher: null, expiresAt: new Date(Date.now() - 25 * HOUR) }),
    );

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "pickup_expired" }));
    expect(committedWrites).toEqual([]);
  });

  it("tells a bot polling an unclaimed, expired registration to stop (410, not 404)", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ status: "UNCLAIMED", secretCipher: null, botKeyId: null, expiresAt: new Date(Date.now() - MINUTE) }),
    );

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "registration_expired" }));
    expect(updatePendingBotMock).not.toHaveBeenCalled();
  });

  it("keeps answering 404 not_yet_claimed while the registration is still open", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ status: "UNCLAIMED", secretCipher: null, botKeyId: null, expiresAt: new Date(Date.now() + 20 * MINUTE) }),
    );

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "not_yet_claimed" }));
  });

  it("reports already_picked_up for a secret collected inside the window", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ pickedUp: true, secretCipher: null }),
    );

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "already_picked_up" }));
    expect(updatePendingBotMock).not.toHaveBeenCalled();
    expect(updateManyPendingBotMock).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown id", async () => {
    (findPendingBotMock as any).mockResolvedValue(null);

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "not_found" }));
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["repeated", ["a", "b"]],
    ["far longer than any issued id", "c".repeat(65)],
  ])("rejects a %s pendingBotId without touching the database", async (_label, id) => {
    const res = await pickup(id);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(findPendingBotMock).not.toHaveBeenCalled();
  });

  it("falls back to the BotUser lookup for rows claimed before botKeyId was stored", async () => {
    (findPendingBotMock as any).mockResolvedValue(
      claimedBot({ botKeyId: null, paymentAddress: "addr_test1legacy" }),
    );
    (findBotUserMock as any).mockResolvedValue({ botKeyId: "legacy-key" });

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ botKeyId: "legacy-key" }));
  });

  it("returns a generic 500 when the database fails", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    (findPendingBotMock as any).mockRejectedValue(new Error("connection reset"));

    const res = await pickup();

    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify((res.json as jest.Mock).mock.calls)).not.toContain("connection reset");
    errorSpy.mockRestore();
  });
});
