/**
 * resolveTransactionRisks resolves every referenced UTxO against the chain
 * before a signer sees the review. These specs pin down how those lookups are
 * scheduled: overlapping rather than one after another, never more than
 * RISK_LOOKUP_CONCURRENCY at once, one address lookup per address, and a
 * result that does not depend on which lookup happened to answer first.
 */
import type { UTxO } from "@meshsdk/core";
import {
  RISK_LOOKUP_CONCURRENCY,
  resolveTransactionRisks,
} from "@/lib/tx-risk/transaction";
import { address, ctx, output, transaction } from "./fixtures/tx-risk";

const own = address("own");

function utxo(n: number, at = own): UTxO {
  return {
    input: { txHash: n.toString(16).padStart(2, "0").repeat(32), outputIndex: 0 },
    output: { address: at, amount: [{ unit: "lovelace", quantity: "3000000" }] },
  };
}

/**
 * A chain stub whose answers are held until released, so a test can see how
 * many lookups were in flight at the same time.
 */
function heldChain(universe: UTxO[]) {
  let inFlight = 0;
  let peak = 0;
  const waiting: (() => void)[] = [];
  const hold = async <T>(value: T): Promise<T> => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise<void>((resolve) => waiting.push(resolve));
    inFlight--;
    return value;
  };
  const provider = {
    fetchUTxOs: jest.fn((hash: string, index?: number) =>
      hold(
        universe.filter(
          (u) => u.input.txHash === hash && u.input.outputIndex === index,
        ),
      ),
    ),
    fetchAddressUTxOs: jest.fn((at: string) =>
      hold(universe.filter((u) => u.output.address === at)),
    ),
  };
  return {
    provider,
    peak: () => peak,
    waiting: () => waiting.length,
    /** Let every held lookup answer, then let the next wave start. */
    async releaseAll() {
      for (const release of waiting.splice(0)) release();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

async function settle<T>(
  chain: ReturnType<typeof heldChain>,
  pending: Promise<T>,
) {
  let done = false;
  void pending.then(() => (done = true));
  for (let i = 0; i < 1000 && !done; i++) await chain.releaseAll();
  return pending;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("resolveTransactionRisks chain lookups", () => {
  test("independent inputs are looked up together, not one after another", async () => {
    const inputs = [1, 2, 3].map((n) => utxo(n));
    const chain = heldChain(inputs);
    const pending = resolveTransactionRisks(
      transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
      ctx,
      chain.provider,
    );
    await tick();
    // All three historical lookups are out before any has answered.
    expect(chain.provider.fetchUTxOs).toHaveBeenCalledTimes(3);
    const result = await settle(chain, pending);
    expect(result.status).toBe("complete");
  });

  test("never has more than RISK_LOOKUP_CONCURRENCY lookups in flight", async () => {
    const inputs = Array.from({ length: RISK_LOOKUP_CONCURRENCY * 3 }, (_, i) =>
      utxo(i + 1),
    );
    const chain = heldChain(inputs);
    const pending = resolveTransactionRisks(
      transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
      ctx,
      chain.provider,
    );
    await tick();
    expect(chain.waiting()).toBe(RISK_LOOKUP_CONCURRENCY);
    const result = await settle(chain, pending);
    expect(chain.peak()).toBe(RISK_LOOKUP_CONCURRENCY);
    expect(chain.provider.fetchUTxOs).toHaveBeenCalledTimes(inputs.length);
    expect(result.status).toBe("complete");
  });

  test("inputs at one address share a single live-UTxO lookup", async () => {
    const inputs = [1, 2, 3, 4].map((n) => utxo(n));
    const chain = heldChain(inputs);
    const result = await settle(
      chain,
      resolveTransactionRisks(
        transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
        ctx,
        chain.provider,
      ),
    );
    expect(chain.provider.fetchAddressUTxOs).toHaveBeenCalledTimes(1);
    expect(chain.provider.fetchAddressUTxOs).toHaveBeenCalledWith(own);
    expect(result.status).toBe("complete");
  });

  test("the assessment does not depend on which lookup answers first", async () => {
    const inputs = [1, 2, 3].map((n) => utxo(n));
    const universe = inputs;
    const tx = transaction({
      spending: inputs.map((u) => u.input),
      outputs: [output(address("key"), "9000000")],
    });
    const inOrder = await resolveTransactionRisks(tx, ctx, {
      fetchUTxOs: jest.fn(async (hash: string) =>
        universe.filter((u) => u.input.txHash === hash),
      ),
      fetchAddressUTxOs: jest.fn(async () => universe),
    });
    // The first input answers last.
    const delays = [30, 10, 0];
    const reversed = await resolveTransactionRisks(tx, ctx, {
      fetchUTxOs: jest.fn(async (hash: string) => {
        const i = universe.findIndex((u) => u.input.txHash === hash);
        await new Promise((resolve) => setTimeout(resolve, delays[i]));
        return universe.filter((u) => u.input.txHash === hash);
      }),
      fetchAddressUTxOs: jest.fn(async () => universe),
    });
    expect(reversed).toEqual(inOrder);
    expect(reversed.status).toBe(inOrder.status);
  });

  test("one unreachable input leaves the review incomplete without dropping the others", async () => {
    const inputs = [1, 2, 3].map((n) => utxo(n));
    const unreachable = inputs[1]!.input.txHash;
    const result = await resolveTransactionRisks(
      transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
      ctx,
      {
        fetchUTxOs: jest.fn(async (hash: string) => {
          if (hash === unreachable) throw new Error("timeout");
          return inputs.filter((u) => u.input.txHash === hash);
        }),
        fetchAddressUTxOs: jest.fn(async () => inputs),
      },
    );
    expect(result.status).toBe("incomplete");
    const unresolved = result.errors.filter((e) => e.code === "input-unresolved");
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]).toMatchObject({ inputRef: inputs[1]!.input });
  });

  test("a failed address lookup is not shared with later inputs at that address", async () => {
    const inputs = [1, 2].map((n) => utxo(n));
    let addressCalls = 0;
    const result = await resolveTransactionRisks(
      transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
      ctx,
      {
        fetchUTxOs: jest.fn(async (hash: string) =>
          inputs.filter((u) => u.input.txHash === hash),
        ),
        // The first address lookup fails transiently; the retry succeeds.
        fetchAddressUTxOs: jest.fn(async () => {
          if (addressCalls++ === 0) throw new Error("429");
          return inputs;
        }),
      },
    );
    // Both inputs waited on the failed lookup; one shared retry resolved them.
    expect(addressCalls).toBe(2);
    expect(result.errors.filter((e) => e.code === "input-unresolved")).toHaveLength(0);
    expect(result.status).toBe("complete");
  });

  test("an address that keeps failing leaves its inputs unresolved after one retry", async () => {
    const inputs = [1, 2].map((n) => utxo(n));
    const fetchAddressUTxOs = jest.fn(async (): Promise<UTxO[]> => {
      throw new Error("offline");
    });
    const result = await resolveTransactionRisks(
      transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
      ctx,
      {
        fetchUTxOs: jest.fn(async (hash: string) =>
          inputs.filter((u) => u.input.txHash === hash),
        ),
        fetchAddressUTxOs,
      },
    );
    expect(fetchAddressUTxOs).toHaveBeenCalledTimes(2);
    expect(result.errors.filter((e) => e.code === "input-unresolved")).toHaveLength(2);
    expect(result.status).toBe("incomplete");
  });

  test("a superseded review stops starting lookups and is reported as superseded", async () => {
    const inputs = Array.from({ length: RISK_LOOKUP_CONCURRENCY * 2 }, (_, i) =>
      utxo(i + 1),
    );
    const chain = heldChain(inputs);
    let current = true;
    const pending = resolveTransactionRisks(
      transaction({ spending: inputs.map((u) => u.input), outputs: [output(own)] }),
      ctx,
      chain.provider,
      () => current,
    );
    await tick();
    current = false;
    const result = await settle(chain, pending);
    // Only the first wave went out; nothing new started once it was stale.
    expect(chain.provider.fetchUTxOs).toHaveBeenCalledTimes(
      RISK_LOOKUP_CONCURRENCY,
    );
    expect(chain.provider.fetchAddressUTxOs).not.toHaveBeenCalled();
    expect(result.errors.some((e) => e.code === "assessment-superseded")).toBe(
      true,
    );
  });
});
