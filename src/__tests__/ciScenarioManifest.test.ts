import { describe, expect, it } from "@jest/globals";
import { bech32 } from "@scure/base";
import { resolveNativeScriptHash, serializeNativeScript } from "@meshsdk/core";
import { buildWallet, getWalletType } from "@/utils/common";
import { resolveExpectedPaymentScriptCbor } from "@/utils/txScriptRecovery";
import type { DbWalletWithLegacy } from "@/types/wallet";
import { legacyPaymentScript, sharePaymentScript, signerOrderScript } from "../../scripts/ci/framework/walletScripts";
import { getScenarioManifest, ROUTE_SCENARIO_IDS } from "../../scripts/ci/scenarios/manifest";
import type { CIBootstrapContext, CIWalletType } from "../../scripts/ci/framework/types";

const hashes = ["dd", "11", "77"].map((part) => part.repeat(28));
const signers = hashes.map((hash) =>
  bech32.encode("addr_test", bech32.toWords(Buffer.from("60" + hash, "hex"))),
);
function paymentFixture(keys: string[], stakeHash?: string) {
  return serializeNativeScript({
    type: "atLeast",
    required: 2,
    scripts: keys.map((keyHash) => ({ type: "sig", keyHash })),
  }, stakeHash, 0, true);
}
const legacy = legacyPaymentScript(signers, 2, 0);
const sdk = paymentFixture([...hashes].sort(), "aa".repeat(28));

const mkContext = (walletTypes: CIWalletType[]): CIBootstrapContext => ({
  schemaVersion: 3,
  createdAt: "2026-04-29T00:00:00.000Z",
  apiBaseUrl: "http://localhost:3000",
  networkId: 0,
  walletTypes,
  wallets: walletTypes.map((type) => ({
    type,
    walletId: `${type}-wallet-id`,
    walletAddress: type === "legacy" ? legacy.address : type === "sdk" ? sdk.address : "addr_test_hierarchical",
    signerAddresses: signers,
  })),
  bots: [
    {
      id: "bot-1",
      paymentAddress: "addr_test_signer_1",
      botKeyId: "bot-key-1",
      botId: "bot-user-1",
    },
  ],
  defaultBotId: "bot-1",
  signerAddresses: signers,
  signerStakeAddresses: ["stake_test_1", "stake_test_2", "stake_test_3"],
});

describe("CI wallet script compatibility", () => {
  const row = {
    signersAddresses: signers,
    signersStakeKeys: [],
    signersDRepKeys: [],
    type: "atLeast",
    numRequiredSigners: 2,
    scriptCbor: legacy.scriptCbor,
    rawImportBodies: null,
  } as unknown as DbWalletWithLegacy;

  it("preserves the funded legacy script in signer order and distinguishes SDK payments", () => {
    expect(legacy).toEqual(paymentFixture(hashes));
    expect(getWalletType(row)).toBe("legacy");
    const wallet = buildWallet(row, 0);
    expect(wallet.address).toBe(legacy.address);
    expect(resolveExpectedPaymentScriptCbor(wallet, 0)).toBe(legacy.scriptCbor);
    expect(sharePaymentScript(legacy.address, sdk.address)).toBe(false);
    expect(() => sharePaymentScript(signers[0]!, sdk.address)).toThrow(/script addresses/);
  });

  it("keeps the exact nested Summon payment script and independently ordered stake script", () => {
    const payment = signerOrderScript(signers, 2);
    expect(payment.scripts.map((sig) => sig.keyHash)).toEqual(hashes);
    const stake = signerOrderScript([...signers].reverse(), 2);
    expect(stake.scripts.map((sig) => sig.keyHash)).toEqual([...hashes].reverse());
    const base = serializeNativeScript(
      { type: "all", scripts: [payment] }, resolveNativeScriptHash(stake), 0, true,
    );
    const multisig = {
      address: base.address,
      payment_script: base.scriptCbor!,
      stake_script: serializeNativeScript(stake, undefined, 0).scriptCbor!,
    };
    const imported = {
      ...row,
      type: "all",
      rawImportBodies: { multisig },
      // Participants may be displayed in a different order from both scripts.
      signersAddresses: [signers[1]!, signers[0]!, signers[2]!],
    };
    expect(getWalletType(imported)).toBe("summon");
    const wallet = buildWallet(imported, 0);
    expect(wallet.address).toBe(multisig.address);
    expect(wallet.scriptCbor).toBe(multisig.payment_script);
    expect(wallet.stakeScriptCbor).toBe(multisig.stake_script);
    expect(resolveExpectedPaymentScriptCbor(wallet, 0)).toBe(multisig.payment_script);
  });
});

describe("route-chain scenario manifest", () => {
  it("runs both lifecycles sequentially when only the stake credential differs", () => {
    const context = mkContext(["legacy", "sdk"]);
    const sorted = legacyPaymentScript([signers[1]!, signers[2]!, signers[0]!], 2, 0);
    context.wallets[0]!.walletAddress = sorted.address;
    expect(sorted.address).not.toBe(sdk.address);
    expect(sharePaymentScript(sorted.address, sdk.address)).toBe(true);
    const [scenario] = getScenarioManifest(context, ["scenario.drep-certificates"]);
    expect(scenario?.parallelBranches).toBeUndefined();
    expect(scenario?.steps).toHaveLength(26);
    expect(scenario?.steps[12]?.id).toBe("v1.botDRepCertificate.legacy.retire.onchain");
    expect(scenario?.steps[13]?.id).toBe("v1.botDRepCertificate.sdk.hygiene");
  });

  it("exposes all known scenario ids for filter validation", () => {
    expect(ROUTE_SCENARIO_IDS).toContain("scenario.proxy-smoke");
    expect(ROUTE_SCENARIO_IDS).toContain("scenario.real-transfer-and-sign");
  });

  it("runs create-wallet before request-heavy default-bot scenarios", () => {
    const scenarios = getScenarioManifest(mkContext(["legacy", "hierarchical", "sdk"]));
    const ids = scenarios.map((scenario) => scenario.id);

    expect(ids.indexOf("scenario.create-wallet")).toBeLessThan(
      ids.indexOf("scenario.bot-identity"),
    );
    expect(ids.indexOf("scenario.create-wallet")).toBeLessThan(
      ids.indexOf("scenario.auth-plane"),
    );
    expect(ids.indexOf("scenario.create-wallet")).toBeLessThan(
      ids.indexOf("scenario.proxy-smoke"),
    );
  });

  it("builds a proxy-smoke subset without requiring ring-transfer wallets", () => {
    const scenarios = getScenarioManifest(mkContext(["legacy"]), ["scenario.proxy-smoke"]);

    expect(scenarios.map((scenario) => scenario.id)).toEqual(["scenario.proxy-smoke"]);
  });

  it("builds a create-wallet subset without running prior auth/proxy scenarios", () => {
    const scenarios = getScenarioManifest(mkContext(["legacy"]), ["scenario.create-wallet"]);

    expect(scenarios.map((scenario) => scenario.id)).toEqual(["scenario.create-wallet"]);
  });

  it("runs legacy and SDK DRep lifecycles as independent parallel branches", () => {
    const [scenario] = getScenarioManifest(mkContext(["legacy", "sdk"]), [
      "scenario.drep-certificates",
    ]);

    expect(scenario?.steps).toEqual([]);
    expect(scenario?.parallelBranches?.map((branch) => branch.id)).toEqual([
      "drep-certificates.legacy",
      "drep-certificates.sdk",
    ]);
    expect(scenario?.parallelBranches?.[0]?.steps.map((step) => step.id)).toEqual([
      "v1.botDRepCertificate.legacy.hygiene",
      "v1.botDRepCertificate.legacy.register.propose",
      "v1.botDRepCertificate.legacy.register.pending",
      "v1.botDRepCertificate.legacy.register.sign.signer1",
      "v1.botDRepCertificate.legacy.register.sign.signer2",
      "v1.botDRepCertificate.legacy.register.cleared",
      "v1.botDRepCertificate.legacy.register.onchain",
      "v1.botDRepCertificate.legacy.retire.propose",
      "v1.botDRepCertificate.legacy.retire.pending",
      "v1.botDRepCertificate.legacy.retire.sign.signer1",
      "v1.botDRepCertificate.legacy.retire.sign.signer2",
      "v1.botDRepCertificate.legacy.retire.cleared",
      "v1.botDRepCertificate.legacy.retire.onchain",
    ]);
    expect(scenario?.parallelBranches?.[1]?.steps).toHaveLength(13);
  });

  it("still fails clearly when ring transfer is requested without all wallet types", () => {
    expect(() =>
      getScenarioManifest(mkContext(["legacy"]), ["scenario.real-transfer-and-sign"]),
    ).toThrow(/Ring transfer scenario requires wallet types/);
  });
});
