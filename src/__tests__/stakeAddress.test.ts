import { describe, expect, it } from "@jest/globals";
import type { DbWalletWithLegacy } from "../types/wallet";
import { normalizeStakeAddress, tryResolveKeyHash } from "../utils/addressCompatibility";
import { buildMultisigWallet, buildWallet } from "../utils/common";
import { checkValidStakeKey, stakeKeyHash } from "../utils/multisigSDK";

const hash = "ab".repeat(28);
const hex = "e0" + hash;
const bech32 = "stake_test1uz46h2at4w46h2at4w46h2at4w46h2at4w46h2at4w46h2cwudutw";

describe("CIP-30 reward addresses", () => {
  it("keeps staking enabled when a stored signer has a hex reward address", () => {
    const wallet: DbWalletWithLegacy = {
      id: "test-wallet",
      name: "Test wallet",
      description: null,
      type: "atLeast",
      numRequiredSigners: 1,
      signersAddresses: ["addr_test1vz46h2at4w46h2at4w46h2at4w46h2at4w46h2at4w46h2cw5nyuy"],
      signersDescriptions: ["Signer"],
      signersStakeKeys: [hex],
      signersDRepKeys: [],
      stakeCredentialHash: null,
      scriptCbor: "",
      verified: [],
      isArchived: false,
      clarityApiKey: null,
      rawImportBodies: null,
      migrationTargetWalletId: null,
      profileImageIpfsUrl: null,
      ownerAddress: null,
      vaultSalt: null,
    };
    const expected = buildWallet({ ...wallet, signersStakeKeys: [bech32] }, 0);
    const actual = buildWallet(wallet, 0);
    expect(actual.signersStakeKeys).toEqual([bech32]);
    expect(wallet.signersStakeKeys).toEqual([hex]);
    expect(buildMultisigWallet(wallet)?.stakingEnabled()).toBe(true);
    expect(actual.capabilities?.canStake).toBe(true);
    expect(actual.capabilities?.stakeAddress).toMatch(/^stake_test1/);
    expect(actual.capabilities?.stakeAddress).toBe(expected.capabilities?.stakeAddress);
    expect(actual.address).toBe(expected.address);
  });

  it.each([hex, "E1" + hash.toUpperCase(), bech32])("resolves %s", (address) => {
    expect(checkValidStakeKey(address)).toBe(true);
    expect(stakeKeyHash(address)).toBe(hash);
    expect(tryResolveKeyHash(address)).toEqual({ keyHash: hash, type: "staking" });
  });

  it("preserves signer slots, bare hashes, and non-reward addresses", () => {
    const slots = ["", hash, "60" + hash, hex, bech32];
    expect(slots.map(normalizeStakeAddress)).toEqual(["", hash, "60" + hash, bech32, bech32]);
  });

  it.each([hash, hex.slice(0, -2), hex + "00", "invalid"])("rejects %s", (address) => {
    expect(checkValidStakeKey(address)).toBe(false);
  });
});
