import { KoiosError } from "@/lib/koios/contracts";

// Pace background lookups separately from interactive requests. Stop the
// batch after repeated failures so it leaves capacity for transaction builds.
type Getter<T> = { get: (path: string) => Promise<T> };

export class ChainThrottleOpenError extends Error {
  constructor() {
    super("Chain lookups paused after repeated failures");
    this.name = "ChainThrottleOpenError";
  }
}

export function isRetryableChainError(error: unknown): boolean {
  if (error instanceof KoiosError) return error.status === 429;
  return (
    error instanceof TypeError &&
    /Failed to fetch|NetworkError|Load failed/i.test(error.message)
  );
}

export interface ChainThrottleOptions {
  minIntervalMs?: number;
  retryDelaysMs?: number[];
  maxConsecutiveFailures?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function createChainThrottle(options: ChainThrottleOptions = {}) {
  const minIntervalMs = options.minIntervalMs ?? 125;
  const retryDelaysMs = options.retryDelaysMs ?? [1000, 3000, 6000];
  const maxConsecutiveFailures = options.maxConsecutiveFailures ?? 3;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? (() => Date.now());

  let nextSlot = 0;
  let consecutiveFailures = 0;

  /** Reserve the next start slot; callers wait for it in reservation order. */
  async function waitForSlot() {
    const start = Math.max(now(), nextSlot);
    nextSlot = start + minIntervalMs;
    const wait = start - now();
    if (wait > 0) await sleep(wait);
  }

  async function get<T>(provider: Getter<T>, path: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (consecutiveFailures >= maxConsecutiveFailures) {
        throw new ChainThrottleOpenError();
      }
      await waitForSlot();
      try {
        const result = await provider.get(path);
        consecutiveFailures = 0;
        return result;
      } catch (error) {
        const delay = retryDelaysMs[attempt];
        if (!isRetryableChainError(error)) throw error;
        if (delay !== undefined) {
          const retryAfter = error instanceof KoiosError ? error.retryAfterMs : undefined;
          await sleep(Math.max(delay, retryAfter ?? 0));
          continue;
        }
        consecutiveFailures++;
        throw error;
      }
    }
  }

  return { get };
}
