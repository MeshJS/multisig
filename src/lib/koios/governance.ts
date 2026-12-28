import { bech32 } from "@scure/base";
import { z } from "zod";
import type { DrepProfile } from "../governance/drep-profile";
import { KoiosError, transactionHash } from "./contracts";

const hex = /^[0-9a-f]{56}$/i;

// CIP-105 encodes the credential kind in its prefix. CIP-129 uses a header byte.
export function drep129(value: string): string {
  const id = value.toLowerCase();
  const decoded = bech32.decodeUnsafe(id);
  let bytes = decoded && bech32.fromWordsUnsafe(decoded.words);
  if (hex.test(id))
    bytes = Uint8Array.from(id.match(/../g)!, (b) => parseInt(b, 16));
  if (!bytes) throw new KoiosError(400, "Invalid DRep ID");
  if (
    bytes.length === 28 &&
    (hex.test(id) ||
      ["drep", "drep_vkh", "drep_script"].includes(decoded?.prefix ?? ""))
  ) {
    bytes = Uint8Array.of(
      decoded?.prefix === "drep_script" ? 35 : 34,
      ...bytes,
    );
  } else if (
    decoded?.prefix !== "drep" ||
    bytes.length !== 29 ||
    (bytes[0] !== 34 && bytes[0] !== 35)
  ) {
    throw new KoiosError(400, "Invalid DRep ID");
  }
  return bech32.encode("drep", bech32.toWords(bytes));
}

const networkId = z.union([z.literal(0), z.literal(1)]);
const directoryFilter = z.enum(["all", "active", "inactive"]);
export type DrepFilter = z.infer<typeof directoryFilter>;
type DirectoryPage = {
  profiles: Array<DrepProfile & { details: NonNullable<DrepProfile["details"]> }>;
  counts: Record<DrepFilter, number>;
  totalLovelace: string;
};
const paging = {
  page: z.number().int().min(1).max(10000),
  count: z.number().int().min(1).max(100),
  order: z.enum(["asc", "desc"]),
};
const drep = z
  .string()
  .max(90)
  .refine((value) => {
    try {
      return drep129(value) === value;
    } catch {
      return false;
    }
  });
const proposal = z
  .object({ hash: transactionHash, index: z.number().int().min(0).max(9999) })
  .strict();
export const governanceRequest = z.discriminatedUnion("operation", [
  z.object({ network: networkId, operation: z.literal("epoch") }).strict(),
  z
    .object({
      network: networkId,
      operation: z.literal("proposals"),
      ...paging,
    })
    .strict(),
  z
    .object({
      network: networkId,
      operation: z.literal("proposal"),
      ...proposal.shape,
    })
    .strict(),
  z
    .object({
      network: networkId,
      operation: z.literal("dreps"),
      ...paging,
      metadata: z.boolean(),
    })
    .strict(),
  z
    .object({
      network: networkId,
      operation: z.literal("drepDirectory"),
      ...paging,
      filter: directoryFilter,
    })
    .strict(),
  z.object({ network: networkId, operation: z.literal("drep"), drep }).strict(),
  z
    .object({ network: networkId, operation: z.literal("drepMetadata"), drep })
    .strict(),
  z
    .object({ network: networkId, operation: z.literal("drepVotes"), drep })
    .strict(),
  z
    .object({
      network: networkId,
      operation: z.literal("drepUpdates"),
      drep,
      ...paging,
    })
    .strict(),
  z
    .object({
      network: networkId,
      operation: z.literal("drepDelegators"),
      drep,
      ...paging,
    })
    .strict(),
]);
export type GovernanceRequest = z.infer<typeof governanceRequest>;
type Proposal = {
  id: string;
  tx_hash: string;
  cert_index: number;
  parameters: unknown;
  metadata: unknown;
  withdrawals: unknown;
};

async function read<T>(input: GovernanceRequest): Promise<T> {
  const request = governanceRequest.parse(input);
  if (typeof window === "undefined") {
    const { readGovernance } = await import("../server/koios/governance");
    return (await readGovernance(request)) as T;
  }
  const response = await fetch("/api/koios", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw KoiosError.fromResponse(response);
  return (await response.json()) as T;
}

function proposalRef(id: string) {
  const decoded = bech32.decodeUnsafe(id);
  const bytes = decoded && bech32.fromWordsUnsafe(decoded.words);
  if (decoded?.prefix !== "gov_action" || bytes?.length !== 33)
    throw new KoiosError(400, "Invalid action ID");
  return {
    hash: Array.from(bytes.slice(0, 32), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join(""),
    index: bytes[32]!,
  };
}

// Keep legacy paths local. Only named, validated reads cross the API boundary.
export function getGovernanceReader(id: number) {
  const network = networkId.parse(id);
  // One list response already carries all details and anchors for this page.
  const pageRows = new Map<string, Proposal>();
  const histories = new Map<string, unknown[]>();
  async function lookup(path: string): Promise<unknown> {
    if (path === "/epochs/latest") return read({ network, operation: "epoch" });
    const [pathname, query] = path.split("?");
    const args = new URLSearchParams(query);
    const paging = {
      page: Number(args.get("page") ?? 1),
      count: Number(args.get("count") ?? 100),
      order:
        args.get("order") === "desc" ? ("desc" as const) : ("asc" as const),
    };
    const parts = pathname!.replace(/\/$/, "").split("/");
    const [, root, kind, id, part, suffix] = parts;
    if (root !== "governance" || parts.length > 6) throw new KoiosError(400);
    if (kind === "dreps" && !suffix) {
      if (!id)
        return read({
          network,
          operation: "dreps",
          ...paging,
          metadata: false,
        });
      const drep = drep129(id);
      if (!part) return read({ network, operation: "drep", drep });
      if (part === "metadata")
        return read({ network, operation: "drepMetadata", drep });
      if (part === "votes") {
        const { page, count, order } = z
          .object({
            page: z.number().int().min(1).max(50),
            count: z.number().int().min(1).max(100),
            order: z.enum(["asc", "desc"]),
          })
          .parse(paging);
        const rows = page === 1 ? undefined : histories.get(drep);
        const votes =
          rows ??
          (await read<unknown[]>({ network, operation: "drepVotes", drep }));
        histories.set(drep, votes);
        return (order === "asc" ? votes : [...votes].reverse()).slice(
          (page - 1) * count,
          page * count,
        );
      }
      if (part === "updates" || part === "delegators")
        return read({
          network,
          operation: part === "updates" ? "drepUpdates" : "drepDelegators",
          drep,
          ...paging,
        });
    }
    if (kind === "proposals") {
      if (!id) {
        const rows = await read<Proposal[]>({
          network,
          operation: "proposals",
          ...paging,
        });
        pageRows.clear();
        for (const row of rows)
          pageRows.set(row.tx_hash + "#" + row.cert_index, row);
        return rows;
      }
      const byId = id.startsWith("gov_action1");
      const ref = byId
        ? proposalRef(id)
        : proposal.parse({
            hash: id,
            index: part && /^\d+$/.test(part) ? Number(part) : undefined,
          });
      const field = byId ? part : suffix;
      const row =
        pageRows.get(ref.hash + "#" + ref.index) ??
        (await read<Proposal>({ network, operation: "proposal", ...ref }));
      if (!field) return row;
      if (field === "metadata") return row.metadata;
      if (field === "withdrawals") return row.withdrawals;
      if (field === "parameters")
        return {
          id: row.id,
          tx_hash: row.tx_hash,
          cert_index: row.cert_index,
          parameters: row.parameters ?? {},
        };
    }
    throw new KoiosError(400, "Unsupported governance lookup");
  }
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    get<T = any>(path: string) {
      return lookup(path) as Promise<T>;
    },
    directory(page: number, count: number, order: "asc" | "desc", filter: DrepFilter) {
      return read<DirectoryPage>({
        network,
        operation: "drepDirectory",
        page,
        count,
        order,
        filter,
      });
    },
    profiles(page: number, count: number, order: "asc" | "desc") {
      return read<DrepProfile[]>({
        network,
        operation: "dreps",
        page,
        count,
        order,
        metadata: true,
      });
    },
  };
}
