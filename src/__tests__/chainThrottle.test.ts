import { describe, expect, it, jest } from "@jest/globals";
import { KoiosError } from "@/lib/koios/contracts";
import {
  ChainThrottleOpenError,
  createChainThrottle,
  isRetryableChainError,
} from "@/utils/chain-throttle";
import { mapWithConcurrency } from "@/utils/concurrency";

/** Virtual clock: sleep advances time instead of waiting. */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

const RATE_LIMITED = new KoiosError(429);
const NETWORK_FAILURE = new TypeError("NetworkError");
const NOT_FOUND = new KoiosError(404);

describe("isRetryableChainError", () => {
  it("treats 429 and status-less network failures as rate limiting", () => {
    expect(isRetryableChainError(RATE_LIMITED)).toBe(true);
    expect(isRetryableChainError(NETWORK_FAILURE)).toBe(true);
    expect(isRetryableChainError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableChainError(NOT_FOUND)).toBe(false);
  });
});

describe("createChainThrottle", () => {
  it("spaces request starts by minIntervalMs even when called in parallel", async () => {
    jest.useFakeTimers({ now: 0 });
    try {
      const starts: number[] = [];
      const throttle = createChainThrottle({ minIntervalMs: 200 });
      const provider = {
        get: async (path: string) => {
          starts.push(Date.now());
          return path;
        },
      };
      const pending = mapWithConcurrency([1, 2, 3, 4, 5], 4, (n) =>
        throttle.get(provider, `/p/${n}`),
      );
      await jest.advanceTimersByTimeAsync(2000);
      expect(await pending).toEqual(["/p/1", "/p/2", "/p/3", "/p/4", "/p/5"]);
      expect(starts).toEqual([0, 200, 400, 600, 800]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("respects Retry-After on a throttled Koios read", async () => {
    const clock = fakeClock();
    const throttle = createChainThrottle(clock);
    const error = KoiosError.fromResponse(
      new Response(null, { status: 429, headers: { "Retry-After": "2" } }),
    );
    const get = jest.fn<() => Promise<string>>()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce("ok");
    await expect(throttle.get({ get }, "/x")).resolves.toBe("ok");
    expect(clock.now()).toBe(2000);
  });

  it("retries a network failure and succeeds", async () => {
    const clock = fakeClock();
    const throttle = createChainThrottle({ ...clock });
    let calls = 0;
    const provider = {
      get: async () => {
        calls++;
        if (calls < 3) throw NETWORK_FAILURE;
        return "ok";
      },
    };
    await expect(throttle.get(provider, "/x")).resolves.toBe("ok");
    expect(calls).toBe(3);
  });

  it("does not retry a definite answer such as 404", async () => {
    const throttle = createChainThrottle({ ...fakeClock() });
    let calls = 0;
    const provider = {
      get: async () => {
        calls++;
        throw NOT_FOUND;
      },
    };
    await expect(throttle.get(provider, "/x")).rejects.toBe(NOT_FOUND);
    expect(calls).toBe(1);
  });

  it("stops sending after repeated rate-limit failures", async () => {
    const throttle = createChainThrottle({
      retryDelaysMs: [],
      maxConsecutiveFailures: 3,
      ...fakeClock(),
    });
    let calls = 0;
    const provider = {
      get: async () => {
        calls++;
        throw RATE_LIMITED;
      },
    };
    const results = await mapWithConcurrency(
      Array.from({ length: 50 }, (_, i) => i),
      1,
      (i) => throttle.get(provider, `/t/${i}`).catch((e: unknown) => e),
    );
    expect(calls).toBe(3);
    expect(results.slice(3).every((r) => r instanceof ChainThrottleOpenError)).toBe(true);
  });

  it("a success resets the failure streak", async () => {
    const throttle = createChainThrottle({
      retryDelaysMs: [],
      maxConsecutiveFailures: 2,
      ...fakeClock(),
    });
    const answers = [RATE_LIMITED, "ok", RATE_LIMITED, "ok"];
    const provider = {
      get: async () => {
        const next = answers.shift();
        if (next instanceof KoiosError) throw next;
        return next;
      },
    };
    const out: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      out.push(await throttle.get(provider, "/x").catch(() => "failed"));
    }
    expect(out).toEqual(["failed", "ok", "failed", "ok"]);
  });
});
