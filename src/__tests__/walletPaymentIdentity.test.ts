import { describe, it, expect } from "@jest/globals";
import {
  resolveNativeScriptHash,
  serializeNativeScript,
  type NativeScript,
} from "@meshsdk/core";
import { Address, HexBlob } from "@meshsdk/core-cst";
import type { DbWalletWithLegacy } from "@/types/wallet";
import { buildWallet, buildMultisigWallet } from "@/utils/common";
import { resolveServerWallet } from "@/lib/server/walletScriptAddress";
import { portableMetadata, transferMetadata } from "@/utils/walletAddressMode";
import { scriptHashFromCbor } from "@/utils/nativeScriptUtils";

const hashes = ["dd", "11", "aa", "44"].map((h) => h.repeat(28));
const signer = (hash: string) =>
  Address.fromBytes(HexBlob("60" + hash)).toBech32();
const rewards = hashes.map((hash) =>
  Address.fromBytes(HexBlob("e0" + hash)).toBech32(),
);
const script = (keys: string[]): NativeScript => ({
  type: "atLeast",
  required: 2,
  scripts: keys.map((keyHash) => ({ type: "sig", keyHash })),
});
const input = serializeNativeScript(script(hashes), undefined, 0);
const sorted = serializeNativeScript(script([...hashes].sort()), undefined, 0);
const row = {
  id: "test",
  name: "Treasury",
  type: "atLeast",
  numRequiredSigners: 2,
  signersAddresses: hashes.map(signer),
  signersStakeKeys: [],
  signersDRepKeys: [],
  signersDescriptions: ["A", "B", "C", "D"],
  rawImportBodies: null,
  stakeCredentialHash: null,
  scriptCbor: sorted.scriptCbor!,
} as unknown as DbWalletWithLegacy;

function check(
  wallet: DbWalletWithLegacy,
  address: string,
  scriptCbor: string,
) {
  const ui = buildWallet(wallet, 0);
  const server = resolveServerWallet(wallet, wallet.signersAddresses[0]!);
  expect(ui.address).toBe(address);
  expect(ui.scriptCbor).toBe(scriptCbor);
  expect(server.address).toBe(address);
  expect(server.scriptCbor).toBe(scriptCbor);
  expect(Address.fromBech32(address).toBytes().slice(2, 58)).toBe(
    scriptHashFromCbor(scriptCbor),
  );
  expect(ui.signersAddresses).toEqual(row.signersAddresses);
  const sdk = buildMultisigWallet(wallet, 0);
  if (sdk) {
    expect(sdk.getScript().address).toBe(address);
    expect(sdk.getPaymentScript()).toBe(scriptCbor);
  }
  return ui;
}

describe("payment script identity", () => {
  it("sorts new wallets even with no stake keys, partial stake keys or only DRep keys", () => {
    for (const keys of [[], ["", ...rewards.slice(1)]]) {
      const wallet = {
        ...row,
        signersStakeKeys: keys,
        rawImportBodies: { paymentScriptMode: "sorted" as const },
      };
      const ui = check(wallet, sorted.address, sorted.scriptCbor!);
      expect(ui.capabilities?.originalAddress).toBeUndefined();
      check(
        { ...wallet, signersDRepKeys: hashes },
        sorted.address,
        sorted.scriptCbor!,
      );
      const exported = transferMetadata(wallet);
      expect(exported).toMatchObject({ paymentScriptMode: "sorted" });
      check(
        {
          ...wallet,
          rawImportBodies: { source: "wallet-transfer", ...exported },
        },
        sorted.address,
        sorted.scriptCbor!,
      );
    }
  });
  it("preserves the former Deposit script despite a differently ordered database script", () => {
    const legacy = check(row, input.address, input.scriptCbor!);
    expect(legacy.capabilities?.stakingUpgradeAddress).toBeUndefined();
    check(
      { ...row, rawImportBodies: { source: "wallet-transfer" } },
      input.address,
      input.scriptCbor!,
    );
    const partial = check(
      { ...row, signersStakeKeys: ["", ...rewards.slice(1)] },
      input.address,
      input.scriptCbor!,
    );
    expect(partial.capabilities?.alternateAddresses).toContain(sorted.address);
    const hex = check(
      { ...row, signersStakeKeys: ["e0" + hashes[0], ...rewards.slice(1)] },
      input.address,
      input.scriptCbor!,
    );
    expect(hex.capabilities?.stakingUpgradeAddress).toBeDefined();
    expect(hex.capabilities?.alternateAddresses).toContain(
      hex.capabilities?.stakingUpgradeAddress,
    );
    expect(hex.capabilities?.alternateAddresses).toContain(sorted.address);
  });
  it("retains both earlier payment-only addresses for a staking wallet", () => {
    const staking = { ...row, signersStakeKeys: rewards };
    const address = serializeNativeScript(
      script([...hashes].sort()),
      resolveNativeScriptHash(script([...hashes].sort())),
      0,
      true,
    ).address;
    const ui = check(staking, address, sorted.scriptCbor!);
    expect(ui.capabilities?.alternateAddresses).toEqual([
      input.address,
      sorted.address,
    ]);
    expect(resolveNativeScriptHash(ui.nativeScript)).toBe(
      scriptHashFromCbor(sorted.scriptCbor),
    );
  });
  it("preserves an explicitly supplied script across JSON export even with a different signer order", () => {
    const original = serializeNativeScript(
      script([...hashes].reverse()),
      undefined,
      0,
    );
    const wallet = {
      ...row,
      scriptCbor: original.scriptCbor!,
      rawImportBodies: {
        provenance: {
          origin: "cbor" as const,
          verifiedSigner: "A",
          importedAt: "today",
        },
      },
    };
    check(wallet, original.address, original.scriptCbor!);
    expect(portableMetadata(wallet)?.paymentScriptMode).toBe("stored");
    const restored = {
      ...row,
      scriptCbor: original.scriptCbor!,
      rawImportBodies: {
        ...transferMetadata(wallet),
        source: "wallet-transfer",
      },
    };
    check(restored, original.address, original.scriptCbor!);
  });
  it("preserves a Summon base address, both scripts and no private metadata in transfers", () => {
    const stake = serializeNativeScript(
      script([...hashes].reverse()),
      undefined,
      0,
    );
    const address = serializeNativeScript(
      script(hashes),
      scriptHashFromCbor(stake.scriptCbor),
      0,
      true,
    ).address;
    const multisig = {
      address,
      payment_script: input.scriptCbor!,
      stake_script: stake.scriptCbor!,
    };
    const wallet = {
      ...row,
      scriptCbor: input.scriptCbor!,
      rawImportBodies: { multisig, users: [{ name: "private" }] },
    };
    const exported = transferMetadata(wallet);
    expect(exported).toEqual({ multisig });
    for (const source of [
      wallet,
      {
        ...wallet,
        rawImportBodies: { ...exported, source: "wallet-transfer" },
      },
    ]) {
      const ui = check(source, address, input.scriptCbor!);
      expect(ui.stakeScriptCbor).toBe(stake.scriptCbor);
      expect(ui.capabilities?.stakingUpgradeAddress).toBeUndefined();
      expect(ui.capabilities?.originalAddress).toBeUndefined();
    }
  });
});
