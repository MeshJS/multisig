import type { IFetcher, IEvaluator } from "@meshsdk/core";
import { getBrowserKoiosReader } from "./client";
import { KoiosError, type Network } from "./contracts";
import {
  actions,
  LedgerRejection,
  meshModels,
  snapshot,
  SubmissionUnknown,
  type Snapshot,
} from "./transactions";

function postTransaction(body: unknown) {
  return fetch("/api/koios-transaction", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function browserTransaction(body: unknown): Promise<unknown> {
  const response = await postTransaction(body);
  if (!response.ok)
    throw new KoiosError(response.status, "Koios transaction operation failed");
  return response.json();
}

export function getBrowserKoiosSubmitter(network: number) {
  const reader = getBrowserKoiosReader(network);
  return {
    ...reader,
    async submitTx(tx: string) {
      const { resolveTxHash } = await import("@meshsdk/core-cst");
      const expected = resolveTxHash(tx);
      try {
        const response = await postTransaction({
          operation: "submit",
          network,
          tx,
        });
        if (response.status === 202 && (await response.json()) === expected)
          return expected;
        if (response.status === 422) {
          const rejection = (await response.json()) as { error?: unknown };
          if (typeof rejection.error === "string")
            throw new LedgerRejection(rejection.error);
        }
      } catch (error) {
        if (error instanceof LedgerRejection) throw error;
      }
      throw new SubmissionUnknown(expected);
    },
  };
}

export function networkId(network: number): Network {
  if (network !== 0 && network !== 1)
    throw new Error("Invalid Cardano network");
  return network;
}

export async function currentParameters(network: number): Promise<Snapshot> {
  const id = networkId(network);
  if (typeof window === "undefined") {
    const { parameters } = await import("../server/koios/parameters");
    return parameters(id);
  }
  return snapshot.parse(
    await browserTransaction({ operation: "parameters", network: id }),
  );
}

const unsupported = async (): Promise<never> => {
  throw new Error("Unsupported Koios lookup");
};

const unusedLookups = {
  fetchAccountInfo: unsupported,
  fetchAddressTxs: unsupported,
  fetchAssetAddresses: unsupported,
  fetchAssetMetadata: unsupported,
  fetchBlockInfo: unsupported,
  fetchCollectionAssets: unsupported,
  fetchTxInfo: unsupported,
  fetchGovernanceProposal: unsupported,
  get: unsupported,
};

// The locked UTXOS SDK reads live UTxOs and historical outputs. Keep enable()
// synchronous up to the wallet prompt, with no parameter fetch on connect.
export function utxosFetcher(network: number): IFetcher {
  return {
    ...getBrowserKoiosReader(network),
    ...unusedLookups,
    async fetchCostModels() {
      return meshModels(await currentParameters(network));
    },
    async fetchProtocolParameters() {
      return (await currentParameters(network)).protocol;
    },
  };
}

// Keep the builder restricted to its actual Mesh fetcher methods. Wallet
// discovery and governance use their own services.
export async function transactionProvider(network: number) {
  const id = networkId(network);
  const reader =
    typeof window === "undefined"
      ? (await import("../server/koios/reader")).getKoiosReader(id)
      : getBrowserKoiosReader(id);
  const initial = await currentParameters(id);
  const checkEpoch = (epoch?: number) => {
    if (epoch !== undefined && epoch !== initial.protocol.epoch)
      throw new Error("Epoch changed. Rebuild the transaction before signing.");
  };
  const evaluateTx: IEvaluator["evaluateTx"] = async (
    tx,
    utxos = [],
    txs = [],
  ) => {
    // Mesh also invokes its evaluator for ordinary key-only payments.
    const { csl } = await import("@meshsdk/core-csl");
    if (!csl.Transaction.from_hex(tx).witness_set().redeemers()?.len())
      return [];
    if (typeof window === "undefined") {
      const { evaluate } = await import("../server/koios/evaluate");
      return evaluate(id, tx, utxos, txs);
    }
    return actions.parse(
      await browserTransaction({
        operation: "evaluate",
        network: id,
        tx,
        utxos,
        txs,
      }),
    );
  };
  const fetcher = {
    ...reader,
    async fetchCostModels(epoch?: number) {
      checkEpoch(epoch);
      return meshModels(initial);
    },
    async fetchProtocolParameters(epoch?: number) {
      checkEpoch(epoch);
      return { ...initial.protocol };
    },
    ...unusedLookups,
  } satisfies IFetcher;
  return {
    fetcher,
    evaluateTx,
    initial,
    async ensureCurrent() {
      const fresh = await currentParameters(id);
      checkEpoch(fresh.protocol.epoch);
      return fresh;
    },
  };
}
