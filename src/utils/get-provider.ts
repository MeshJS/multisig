import type { UTxO } from "@meshsdk/core";
import type { TxFlowData, BlockfrostTxUtxos } from "@/types/blockfrost";
import type { TxInfo } from "@/types/transaction";
import { getBrowserKoiosReader } from "@/lib/koios/client";
import { createReader, KoiosError } from "@/lib/koios/contracts";
import { currentParameters, networkId } from "@/lib/koios/provider";
import {
  HANDLE_POLICY,
  walletRequest,
  type WalletRequest,
} from "@/lib/koios/wallet";
import { getGovernanceReader } from "@/lib/koios/governance";

async function walletRead<T>(input: WalletRequest): Promise<T> {
  const request = walletRequest.parse(input);
  if (typeof window === "undefined") {
    const { readWallet } = await import("@/lib/server/koios/wallet");
    return (await readWallet(request)) as T;
  }
  const response = await fetch("/api/koios", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new KoiosError(response.status);
  return (await response.json()) as T;
}

export function walletAmounts(utxos: UTxO[]) {
  const amounts = new Map<string, bigint>();
  for (const { output } of utxos) {
    for (const { unit, quantity } of output.amount)
      amounts.set(unit, (amounts.get(unit) ?? 0n) + BigInt(quantity));
  }
  return Array.from(amounts, ([unit, total]) => ({
    unit,
    quantity: total.toString(),
  }));
}

export function getProvider(id: number) {
  const network = networkId(id);
  const governance = getGovernanceReader(network);
  const reader =
    typeof window === "undefined"
      ? createReader(network, async (r) =>
          (await import("@/lib/server/koios/reader")).readKoios(r),
        )
      : getBrowserKoiosReader(network);
  const fetchTxFlowData = (hash: string) =>
    walletRead<TxFlowData>({ network, operation: "transaction", hash });
  const fetchHistory = (
    address: string,
    page = 1,
    count = 100,
    order: "asc" | "desc" = "desc",
  ) =>
    walletRead<{ tx: TxInfo; utxos: BlockfrostTxUtxos }[]>({
      network,
      operation: "history",
      address,
      page,
      count,
      order,
    });
  // Translate the remaining local get() contracts here. Only validated,
  // named wallet operations cross the browser boundary.
  async function lookup(path: string): Promise<unknown> {
    if (/^\/(governance|epochs)\//.test(path))
      return governance.get(path);
    const [pathname, search] = path.split("?");
    const args = new URLSearchParams(search);
    const page = Number(args.get("page") ?? 1),
      count = Number(args.get("count") ?? 100);
    const [, group, value = "", suffix] = pathname!.split("/");
    switch (group) {
      case "accounts":
        return walletRead({
          network,
          operation: suffix === "addresses" ? "addresses" : "account",
          stake: value,
        });
      case "addresses": {
        if (suffix === "transactions") {
          const rows = await fetchHistory(
            value,
            page,
            count,
            args.get("order") === "desc" ? "desc" : "asc",
          );
          return rows.map((row) => row.tx);
        }
        if (suffix) break;
        return {
          address: value,
          amount: walletAmounts(await reader.fetchAddressUTxOs(value)),
        };
      }
      case "assets":
        return walletRead({ network, operation: "asset", unit: value });
      case "pools":
        return value === "extended"
          ? walletRead({ network, operation: "pools", page, count })
          : walletRead({ network, operation: "poolMetadata", pool: value });
      case "txs":
        if (suffix === "utxos")
          return walletRead({ network, operation: "utxos", hash: value });
        if (!suffix) return (await fetchTxFlowData(value)).info;
        break;
      case "scripts":
        if (
          typeof window === "undefined" &&
          suffix === "json" &&
          /^[a-f0-9]{56}$/i.test(value)
        ) {
          const { scriptJson } = await import("@/lib/server/koios/discovery");
          return scriptJson(network, value.toLowerCase());
        }
    }
    throw new Error("Unsupported wallet lookup");
  }
  return {
    ...reader,
    fetchTxFlowData,
    fetchHistory,
    async fetchRegistrations() {
      if (typeof window !== "undefined")
        throw new Error("Server-only discovery");
      return (await import("@/lib/server/koios/discovery")).registrations(
        network,
      );
    },
    async fetchProtocolParameters() {
      return (await currentParameters(network)).protocol;
    },
    fetchHandleAddress(handle: string) {
      const name = Array.from(
        new TextEncoder().encode(handle.replace(/^\$/, "")),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
      if (!name || network !== 1) throw new Error("Expected a Mainnet handle");
      return walletRead<string>({
        network,
        operation: "handle",
        unit: HANDLE_POLICY + name,
      });
    },
    // Match the generic Mesh accessor while existing consumers migrate.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    get<T = any>(path: string) {
      return lookup(path) as Promise<T>;
    },
  };
}
