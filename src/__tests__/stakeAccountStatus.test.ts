import { KoiosError } from "@/lib/koios/contracts";
import { describe, expect, it, jest } from "@jest/globals";

import { fetchStakeAccountStatus } from "@/lib/staking/stake-account-status";

function provider(impl: (url: string) => Promise<unknown>) {
  return { get: jest.fn(impl) };
}

describe("fetchStakeAccountStatus", () => {
  it("reports a registered, delegated account", async () => {
    const p = provider(async () => ({ active: true, active_epoch: 300, pool_id: "pool1abc" }));
    await expect(fetchStakeAccountStatus(p, " stake_test1uqx ")).resolves.toEqual({
      active: true,
      poolId: "pool1abc",
    });
    expect(p.get).toHaveBeenCalledWith("/accounts/stake_test1uqx");
  });

  it("normalizes a registered but undelegated account", async () => {
    const p = provider(async () => ({ active: true, active_epoch: 300, pool_id: null }));
    await expect(fetchStakeAccountStatus(p, "stake_test1uqx")).resolves.toEqual({
      active: true,
      poolId: null,
    });
  });

  it("treats a deregistered account as inactive even though active_epoch is set", async () => {
    // The case Mesh's fetchAccountInfo gets wrong (active || active_epoch !== null).
    const p = provider(async () => ({ active: false, active_epoch: 310, pool_id: null }));
    await expect(fetchStakeAccountStatus(p, "stake_test1uqx")).resolves.toEqual({
      active: false,
      poolId: null,
    });
  });

  it("treats an account seen on chain but never registered as inactive", async () => {
    const p = provider(async () => ({ active: false, active_epoch: null, pool_id: null }));
    await expect(fetchStakeAccountStatus(p, "stake_test1uqx")).resolves.toEqual({
      active: false,
      poolId: null,
    });
  });

  it("treats a confirmed missing registration as inactive", async () => {
    const p = provider(async () => { throw new KoiosError(404); });
    await expect(fetchStakeAccountStatus(p, "stake_test1uqx")).resolves.toEqual({ active: false, poolId: null });
  });

  it.each([new KoiosError(429), new KoiosError(502), new Error("Request 404 failed")])(
    "propagates lookup failures without guessing registration (%s)",
    async (error) => {
      const p = provider(async () => { throw error; });
      await expect(fetchStakeAccountStatus(p, "stake_test1uqx")).rejects.toBe(error);
    },
  );
});
