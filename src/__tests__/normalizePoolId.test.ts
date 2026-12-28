import { describe, expect, it } from "@jest/globals";
import { resolvePoolId } from "@meshsdk/core";
import { isCurrentPool, normalizePoolIdForDelegation } from "@/utils/normalizePoolId";

describe("normalizePoolIdForDelegation", () => {
  it("normalizes 56-char hex", () => {
    const hex = "0".repeat(56);
    expect(normalizePoolIdForDelegation(hex)).toBe(resolvePoolId(hex));
  });
});

describe("isCurrentPool", () => {
  const hex = "af".repeat(28);
  const pool = resolvePoolId(hex);
  it("matches a selected pool hash against the delegated bech32 ID", () => {
    expect(isCurrentPool(pool, hex.toUpperCase())).toBe(true);
    expect(isCurrentPool(pool, pool)).toBe(true);
  });
  it("ignores incomplete, missing and different selections", () => {
    expect(isCurrentPool(null, hex)).toBe(false);
    expect(isCurrentPool(pool, "pool1")).toBe(false);
    expect(isCurrentPool(pool, "00".repeat(28))).toBe(false);
  });
});
