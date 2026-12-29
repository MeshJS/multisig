import { KoiosError } from "@/lib/koios/contracts";
import { describe, expect, it, jest } from "@jest/globals";

import { fetchDrepStatus } from "@/lib/governance/drep-status";

function provider(impl: (url: string) => Promise<unknown>) {
  return { get: jest.fn(impl) };
}

describe("fetchDrepStatus", () => {
  it("reports a registered DRep", async () => {
    const p = provider(async () => ({ drep_id: "drep1abc", active: true, amount: "1000" }));
    await expect(fetchDrepStatus(p, " drep1abc ")).resolves.toEqual({ active: true });
    expect(p.get).toHaveBeenCalledWith("/governance/dreps/drep1abc");
  });

  it("treats a retired DRep as inactive even though its record exists", async () => {
    const p = provider(async () => ({ drep_id: "drep1abc", active: false, retired: true }));
    await expect(fetchDrepStatus(p, "drep1abc")).resolves.toEqual({ active: false });
  });

  it("treats a record without an active flag as inactive", async () => {
    const p = provider(async () => ({ drep_id: "drep1abc" }));
    await expect(fetchDrepStatus(p, "drep1abc")).resolves.toEqual({ active: false });
    const empty = provider(async () => null);
    await expect(fetchDrepStatus(empty, "drep1abc")).resolves.toEqual({ active: false });
  });

  it("treats a confirmed missing registration as inactive", async () => {
    const p = provider(async () => { throw new KoiosError(404); });
    await expect(fetchDrepStatus(p, "drep1abc")).resolves.toEqual({ active: false });
  });

  it.each([new KoiosError(429), new KoiosError(502), new Error("Request 404 failed")])(
    "propagates lookup failures without guessing registration (%s)",
    async (error) => {
      const p = provider(async () => { throw error; });
      await expect(fetchDrepStatus(p, "drep1abc")).rejects.toBe(error);
    },
  );
});
