import { KoiosError, type Network } from "../../koios/contracts";

// Kept independent of Next's env loader so the CI runners can use this module.
const bases = [
  "https://preprod.koios.rest/api/v1",
  "https://api.koios.rest/api/v1",
] as const;

export function koiosBase(network: unknown) {
  if (network === 0 || network === "0") return bases[0];
  if (network === 1 || network === "1") return bases[1];
  return undefined;
}

type Read = {
  endpoint:
    | "address_utxos"
    | "address_txs"
    | "tx_by_metalabel"
    | "tx_cbor"
    | "script_info"
    | "account_info"
    | "account_addresses"
    | "asset_info"
    | "asset_addresses"
    | "asset_history"
    | "pool_list"
    | "pool_info"
    | "pool_metadata"
    | "tx_info"
    | "proposal_list"
    | "proposal_votes"
    | "drep_list"
    | "drep_info"
    | "drep_metadata"
    | "drep_delegators"
    | "drep_updates"
    | "epoch_info"
    | "drep_votes"
    | "tip"
    | "epoch_params";
  query: Record<string, string>;
  body?: Record<string, unknown>;
  retry?: boolean;
  window?: { offset: number; count: number };
};

const PAGE_SIZE = 500;
const MAX_PAGES = 20;
const TIMEOUT_MS = 15_000;
const MAX_ACTIVE = 8;
const WINDOW_MS = 10_000;
const MAX_STARTS = 100;

// Share capacity across handlers on this instance. Deployment-wide headroom
// still depends on replica count and the selected Koios tier.
class ReadLimit {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private starts: number[] = [];

  async run<T>(request: () => Promise<T>): Promise<T> {
    if (this.active < MAX_ACTIVE) {
      this.active++;
    } else {
      if (this.waiting.length >= MAX_STARTS) throw new KoiosError(429);
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    try {
      const now = Date.now();
      this.starts = this.starts.filter((start) => start > now - WINDOW_MS);
      if (this.starts.length >= MAX_STARTS) {
        throw new KoiosError(
          429,
          "Koios read limit reached",
          this.starts[0]! + WINDOW_MS - now,
        );
      }
      this.starts.push(now);
      return await request();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

const limits = [new ReadLimit(), new ReadLimit()] as const;

function retryDelay(header: string | null | undefined) {
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

class InvalidResponse extends KoiosError {
  constructor() {
    super(502, "Invalid Koios response");
  }
}

async function readPage<T>(
  network: Network,
  read: Read,
  offset: number,
  deadline: number,
  limit: number,
) {
  const params = new URLSearchParams(read.query);
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  const url = `${bases[network]}/${read.endpoint}?${params}`;
  const headers = authHeaders(network);
  headers.Prefer = "count=exact";
  if (read.body) headers["Content-Type"] = "application/json";

  for (let attempt = 0; ; attempt++) {
    try {
      return await limits[network].run(async () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new KoiosError(504);
        const signal = AbortSignal.timeout(remaining);
        try {
          const response = await fetch(url, {
            method: read.body ? "POST" : "GET",
            body: read.body ? JSON.stringify(read.body) : undefined,
            redirect: "error",
            cache: "no-store",
            headers,
            signal,
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            // Koios reports a missing record as a successful empty list.
            // A missing endpoint must never turn into an empty wallet.
            if (
              response.status === 404 &&
              read.endpoint !== "drep_votes"
            ) {
              throw new InvalidResponse();
            }
            throw new KoiosError(
              response.status,
              undefined,
              retryDelay(response.headers?.get("retry-after")),
            );
          }
          const rows: unknown = await response.json();
          if (!Array.isArray(rows) || rows.length > PAGE_SIZE)
            throw new InvalidResponse();
          return {
            rows: rows as T[],
            range: response.headers?.get("content-range"),
          };
        } catch (error) {
          if (error instanceof KoiosError) throw error;
          if (signal.aborted) throw new KoiosError(504);
          if (error instanceof SyntaxError) throw new InvalidResponse();
          // Never propagate upstream payloads or transport errors containing request details.
          throw new KoiosError(503);
        }
      });
    } catch (error) {
      if (
        !(error instanceof KoiosError) ||
        attempt ||
        read.retry === false ||
        ![429, 502, 503, 504].includes(error.status) ||
        error instanceof InvalidResponse
      )
        throw error;
      const wait = error.retryAfterMs ?? 250;
      if (Date.now() + wait >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

export async function koiosRows<T>(base: string, read: Read): Promise<T[]> {
  if (typeof window !== "undefined")
    throw new Error("Use the same-origin Koios client");
  if (base !== bases[0] && base !== bases[1])
    throw new KoiosError(400, "Invalid Koios network");
  const network = base === bases[0] ? 0 : 1;
  const deadline = Date.now() + TIMEOUT_MS;
  const result: T[] = [];
  let total: number | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = (read.window?.offset ?? 0) + result.length;
    const limit = read.window
      ? Math.min(PAGE_SIZE, read.window.count - result.length)
      : PAGE_SIZE;
    const { rows, range } = await readPage<T>(
      network,
      read,
      offset,
      deadline,
      limit,
    );
    if (rows.length > limit) throw new InvalidResponse();
    if (range) {
      const match = /^(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/.exec(range);
      if (!match) throw new InvalidResponse();
      if (
        rows.length
          ? Number(match[1]) !== offset ||
            Number(match[2]) !== offset + rows.length - 1
          : match[1] !== undefined
      )
        throw new InvalidResponse();
      if (match[3] !== "*") {
        const count = Number(match[3]);
        if (total !== undefined && total !== count) throw new InvalidResponse();
        total = count;
      }
    }
    result.push(...rows);
    const end = offset + rows.length;
    if (total !== undefined) {
      if (end === total || (!rows.length && offset > total)) return result;
      if (!rows.length || end > total) throw new InvalidResponse();
    } else if (!rows.length || (!range && rows.length < limit)) {
      return result;
    }
    if (result.length === read.window?.count) return result;
  }
  throw new KoiosError(502, "Koios pagination limit reached");
}

// Only split read batches. A 413 on a single hash must reach the caller.
async function txInfoBatch<T>(
  base: string,
  hashes: string[],
  flags: Record<string, boolean>,
): Promise<T[]> {
  try {
    return await koiosRows<T>(base, {
      endpoint: "tx_info",
      query: { order: "tx_hash.asc" },
      body: { ...flags, _tx_hashes: hashes },
    });
  } catch (error) {
    if (
      !(error instanceof KoiosError) ||
      error.status !== 413 ||
      hashes.length < 2
    )
      throw error;
    const middle = Math.floor(hashes.length / 2);
    const left = await txInfoBatch<T>(base, hashes.slice(0, middle), flags);
    return left.concat(await txInfoBatch<T>(base, hashes.slice(middle), flags));
  }
}

export async function txInfoRows<T extends { tx_hash: string }>(
  base: string,
  hashes: string[],
  flags: Record<string, boolean>,
) {
  const requested = new Set(hashes.map((hash) => hash.toLowerCase()));
  const byHash = new Map<string, T>();
  for (const row of await txInfoBatch<T>(base, [...requested], flags)) {
    if (typeof row?.tx_hash !== "string") throw new InvalidResponse();
    const hash = row.tx_hash.toLowerCase();
    if (!requested.has(hash) || byHash.has(hash)) throw new InvalidResponse();
    byHash.set(hash, row);
  }
  const rows: T[] = [];
  const missing: string[] = [];
  for (const hash of requested) {
    const row = byHash.get(hash);
    if (row) rows.push(row);
    else missing.push(hash);
  }
  return { rows, missing };
}

function authHeaders(network: Network) {
  const token = (
    network === 0
      ? process.env.KOIOS_TOKEN_PREPROD
      : process.env.KOIOS_TOKEN_MAINNET
  )?.trim();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

// Single requests only. Never paginate, split, redirect or retry a transaction.
export async function transactionRequest(
  network: Network,
  request:
    | { endpoint: "cli_protocol_params" }
    | { endpoint: "ogmios"; json: string }
    | { endpoint: "submittx"; cbor: string },
) {
  if (typeof window !== "undefined" || !koiosBase(network))
    throw new KoiosError(400);
  const headers = authHeaders(network);
  const body =
    request.endpoint === "submittx"
      ? Buffer.from(request.cbor, "hex")
      : request.endpoint === "ogmios"
        ? request.json
        : undefined;
  if (body)
    headers["Content-Type"] =
      request.endpoint === "submittx" ? "application/cbor" : "application/json";
  return limits[network].run(async () => {
    const signal = AbortSignal.timeout(20000);
    try {
      const response = await fetch(`${bases[network]}/${request.endpoint}`, {
        method: body ? "POST" : "GET",
        headers,
        body,
        signal,
        cache: "no-store",
        redirect: "error",
      });
      const text = await response.text();
      if (request.endpoint !== "submittx" && !response.ok)
        throw new KoiosError(response.status);
      return { status: response.status, text };
    } catch (error) {
      if (error instanceof KoiosError) throw error;
      throw new KoiosError(signal.aborted ? 504 : 503);
    }
  });
}
