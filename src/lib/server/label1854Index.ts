/** Shared oldest-first CIP-0146 discovery snapshot. The existing TTL and
 * in-flight sweep are isolated by network. Failures are never cached. */
export const TTL_MS = 60_000;

export type Label1854Provider = {
  fetchRegistrations: () => Promise<unknown>;
};

export type Label1854Snapshot = {
  /** Registrations, oldest first. Shared between callers: don't mutate. */
  items: readonly unknown[];
  /** When the sweep that produced `items` started (ms since epoch). */
  fetchedAt: number;
};

const cache = new Map<number, Label1854Snapshot>();
const inFlight = new Map<number, Promise<Label1854Snapshot>>();
/** Bumped by resetLabel1854Cache so a sweep started before a reset can't write after it. */
let generation = 0;

async function sweep(provider: Label1854Provider): Promise<readonly unknown[]> {
  const items = await provider.fetchRegistrations();
  if (!Array.isArray(items)) throw new Error("Invalid response format from provider");
  return Object.freeze(items);
}

/**
 * All label-1854 registrations on `networkId`, oldest first, with the time
 * the sweep that produced them started.
 *
 * `getProvider` is only called when a sweep actually runs.
 */
export function getLabel1854Registrations(
  networkId: number,
  getProvider: () => Label1854Provider,
  now: () => number = Date.now,
): Promise<Label1854Snapshot> {
  const cached = cache.get(networkId);
  if (cached && now() - cached.fetchedAt < TTL_MS) {
    return Promise.resolve(cached);
  }

  const pending = inFlight.get(networkId);
  if (pending) return pending;

  const startedAt = now();
  const startedIn = generation;
  // Promise.resolve().then: a throwing getProvider rejects like any other
  // failure instead of escaping synchronously.
  const run: Promise<Label1854Snapshot> = Promise.resolve()
    .then(() => sweep(getProvider()))
    .then((items) => {
      const snapshot = { items, fetchedAt: startedAt };
      if (startedIn === generation) cache.set(networkId, snapshot);
      return snapshot;
    })
    .finally(() => {
      if (inFlight.get(networkId) === run) inFlight.delete(networkId);
    });
  inFlight.set(networkId, run);
  return run;
}

/** Test hook: forget every cached and in-flight sweep. */
export function resetLabel1854Cache(): void {
  generation++;
  cache.clear();
  inFlight.clear();
}
