import { describe, expect, it, jest } from "@jest/globals";
import { MeshTxBuilder } from "@meshsdk/core";
import { csl } from "@meshsdk/core-csl";
import { resolveTxHash } from "@meshsdk/core-cst";
import { bech32 } from "@scure/base";
import type { DbWalletWithLegacy } from "@/types/wallet";
import { buildWallet } from "@/utils/common";
import { scriptHashFromCbor } from "@/utils/nativeScriptUtils";
import {
  buildStakingActionConfigs,
  buildWalletVoteDelegation,
} from "@/utils/stakingCertificates";
import {
  nativeScriptReadiness,
  transactionReadiness,
  verifiedWitnessKeyHashes,
} from "@/utils/transactionReadiness";
import { mergeSignerWitnesses } from "@/utils/txSignUtils";
import {
  buildLegacyStylePaymentScriptCbor,
  replaceNativeScriptWitness,
  shouldSubmitMultisigTx,
  submitTxWithScriptRecovery,
} from "@/utils/txScriptRecovery";

function keyAddress(key: csl.PrivateKey, stake = false) {
  const bytes = [stake ? 0xe0 : 0x60, ...key.to_public().hash().to_bytes()];
  return bech32.encode(
    stake ? "stake_test" : "addr_test",
    bech32.toWords(Uint8Array.from(bytes)),
    false,
  );
}

// Deliberately keep signer slots in reverse payment-hash order.
const members = Array.from({ length: 3 }, () => ({
  payment: csl.PrivateKey.generate_ed25519(),
  stake: csl.PrivateKey.generate_ed25519(),
})).sort((a, b) =>
  b.payment
    .to_public()
    .hash()
    .to_hex()
    .localeCompare(a.payment.to_public().hash().to_hex()),
);
const wallet = buildWallet(
  {
    id: "withdrawal-test",
    name: "Test treasury",
    description: null,
    verified: [],
    isArchived: false,
    ownerAddress: null,
    clarityApiKey: null,
    migrationTargetWalletId: null,
    profileImageIpfsUrl: null,
    stakeCredentialHash: null,
    vaultSalt: null,
    type: "atLeast",
    numRequiredSigners: 2,
    signersAddresses: members.map((m) => keyAddress(m.payment)),
    signersStakeKeys: members.map((m) => keyAddress(m.stake, true)),
    signersDescriptions: ["A", "B", "C"],
    signersDRepKeys: [],
    rawImportBodies: { paymentScriptMode: "sorted" },
    scriptCbor: "",
  } satisfies DbWalletWithLegacy,
  0,
);
const rewardAddress = wallet.capabilities!.stakeAddress!;
const paymentHash = scriptHashFromCbor(wallet.scriptCbor)!;
const stakeHash = scriptHashFromCbor(wallet.stakeScriptCbor)!;
const rewards = "137135815";

describe("wallet DRep directory", () => {
  const drepId = "drep1ygqgayvx8yzsaj9hprja3l6jy3v4px9z3u8uvecuvm3f92ce7mckx";
  const input = {
    input: { txHash: "11".repeat(32), outputIndex: 0 },
    output: {
      amount: [{ unit: "lovelace", quantity: "9000000" }],
      address: wallet.address,
    },
  };

  it.each([true, false])(
    "delegates only the multisig vote (stake registered = %s)",
    async (registered) => {
      const builder = new MeshTxBuilder().setNetwork("preprod");
      buildWalletVoteDelegation(builder, wallet, [input], drepId, registered);
      const tx = csl.Transaction.from_hex(await builder.complete());
      const certificates = tx.body().certs()!;
      expect(certificates.len()).toBe(registered ? 1 : 2);
      if (!registered) {
        const registration = certificates.get(0).as_stake_registration()!;
        expect(registration.stake_credential().to_scripthash()?.to_hex()).toBe(
          stakeHash,
        );
      }
      const delegation = certificates
        .get(certificates.len() - 1)
        .as_vote_delegation()!;
      expect(delegation.stake_credential().to_scripthash()?.to_hex()).toBe(
        stakeHash,
      );
      expect(delegation.drep().to_key_hash()?.to_hex()).toBe(
        "008e918639050ec8b708e5d8ff5224595098a28f0fc6671c66e292ab",
      );
      expect(tx.body().outputs().get(0).address().to_bech32()).toBe(
        wallet.address,
      );
      const scripts = tx.witness_set().native_scripts()!;
      expect(
        [scripts.get(0).hash().to_hex(), scripts.get(1).hash().to_hex()].sort(),
      ).toEqual([paymentHash, stakeHash].sort());
    },
  );

  it("rejects inputs belonging to the personal signer", () => {
    const personal = {
      ...input,
      output: { ...input.output, address: wallet.signersAddresses[0]! },
    };
    expect(() =>
      buildWalletVoteDelegation(
        new MeshTxBuilder(),
        wallet,
        [personal],
        drepId,
        true,
      ),
    ).toThrow(/inputs from this multisig/);
  });

  it.each([
    ["Always Abstain", csl.DRepKind.AlwaysAbstain],
    ["Always No Confidence", csl.DRepKind.AlwaysNoConfidence],
  ] as const)("builds %s without a pool certificate", async (choice, kind) => {
    for (const registered of [true, false]) {
      const builder = new MeshTxBuilder().setNetwork("preprod");
      buildWalletVoteDelegation(builder, wallet, [input], choice, registered);
      const tx = csl.Transaction.from_hex(await builder.complete());
      const certificates = tx.body().certs()!;
      expect(certificates.len()).toBe(registered ? 1 : 2);
      if (!registered)
        expect(certificates.get(0).as_stake_registration()).toBeDefined();
      const vote = certificates
        .get(certificates.len() - 1)
        .as_vote_delegation()!;
      expect(vote.drep().kind()).toBe(kind);
      expect(vote.stake_credential().to_scripthash()?.to_hex()).toBe(stakeHash);
      expect(tx.body().outputs().get(0).address().to_bech32()).toBe(
        wallet.address,
      );
      const partial = sign(sign(tx.to_hex(), 0), 1, "payment");
      expect(nativeScriptReadiness(partial, wallet).nativeSatisfied).toBe(
        false,
      );
      expect(
        nativeScriptReadiness(sign(partial, 1, "stake"), wallet)
          .nativeSatisfied,
      ).toBe(true);
    }
  });

  it("rejects unrecognized delegation choices", () => {
    expect(() =>
      buildWalletVoteDelegation(
        new MeshTxBuilder(),
        wallet,
        [input],
        "invalid",
        true,
      ),
    ).toThrow(/valid DRep/);
  });

  it("requires the stake script for vote delegation even without withdrawals", async () => {
    const builder = new MeshTxBuilder().setNetwork("preprod");
    buildWalletVoteDelegation(builder, wallet, [input], drepId, true);
    const partial = sign(sign(await builder.complete(), 0), 1, "payment");
    const status = nativeScriptReadiness(partial, wallet);
    expect(status.nativeIssue).toMatch(/missing stake signatures/i);
    expect(status.missingStakeKeyHashes).toContain(
      members[1]!.stake.to_public().hash().to_hex(),
    );
    expect(status.missingStakeKeyHashes).not.toContain(
      members[0]!.stake.to_public().hash().to_hex(),
    );
    expect(
      nativeScriptReadiness(sign(partial, 1, "stake"), wallet).nativeSatisfied,
    ).toBe(true);
  });
});

async function withdrawal() {
  const txBuilder = new MeshTxBuilder().setNetwork("preprod");
  txBuilder
    .txIn(
      "11".repeat(32),
      0,
      [{ unit: "lovelace", quantity: "9000000" }],
      wallet.address,
    )
    .txInScript(wallet.scriptCbor);
  buildStakingActionConfigs({
    txBuilder,
    rewardAddress,
    stakingScript: wallet.stakeScriptCbor!,
    poolHex: "",
    rewards,
  }).withdrawal.execute();
  return txBuilder.changeAddress(wallet.address).complete();
}

function sign(txHex: string, index: number, only?: "payment" | "stake") {
  const member = members[index]!;
  const witnesses = csl.TransactionWitnessSet.new();
  const keys = csl.Vkeywitnesses.new();
  for (const key of only ? [member[only]] : [member.payment, member.stake]) {
    keys.add(
      csl.Vkeywitness.new(
        csl.Vkey.new(key.to_public()),
        key.sign(Buffer.from(resolveTxHash(txHex), "hex")),
      ),
    );
  }
  witnesses.set_vkeys(keys);
  const merged = mergeSignerWitnesses(txHex, witnesses.to_hex());
  expect(merged.invalidVkeyPubKeysHex).toEqual([]);
  return merged.txHex;
}

function expectBothScripts(hex: string) {
  const tx = csl.Transaction.from_hex(hex);
  const scripts = tx.witness_set().native_scripts()!;
  expect(scripts.len()).toBe(2);
  expect(
    [scripts.get(0).hash().to_hex(), scripts.get(1).hash().to_hex()].sort(),
  ).toEqual([paymentHash, stakeHash].sort());
  const withdrawals = tx.body().withdrawals()!;
  const address = withdrawals.keys().get(0);
  expect(address.to_address().to_bech32()).toBe(rewardAddress);
  expect(address.payment_cred().to_scripthash()?.to_hex()).toBe(stakeHash);
  expect(withdrawals.get(address)?.to_str()).toBe(rewards);
  expect(verifiedWitnessKeyHashes(hex).size).toBe(4);
}

describe("SDK multisig reward withdrawal", () => {
  it("checks a legacy withdrawal before restoring its omitted stake script", async () => {
    const partial = sign(sign(await withdrawal(), 0), 1, "payment");
    const legacy = replaceNativeScriptWitness(partial, wallet.scriptCbor);
    expect(nativeScriptReadiness(legacy, wallet).nativeIssue).toMatch(
      /missing stake signatures/i,
    );
    expect(
      nativeScriptReadiness(sign(legacy, 1, "stake"), wallet).nativeSatisfied,
    ).toBe(true);
  });

  it("accepts different sets of signers satisfying each threshold", async () => {
    const partial = sign(sign(await withdrawal(), 0), 1, "payment");
    // Four valid signatures alone do not establish both thresholds.
    const wrongRole = sign(partial, 2, "payment");
    expect(verifiedWitnessKeyHashes(wrongRole).size).toBe(4);
    expect(nativeScriptReadiness(wrongRole, wallet).nativeSatisfied).toBe(
      false,
    );
    const complete = sign(partial, 2, "stake");
    expect(nativeScriptReadiness(complete, wallet).nativeSatisfied).toBe(true);
  });

  it.each(["payment", "stake"] as const)(
    "keeps a withdrawal pending until the missing %s signature is added",
    async (missing) => {
      const unsigned = await withdrawal();
      const provider = {
        fetchAddressUTxOs: async () => [],
        fetchUTxOs: async () => [],
      };
      const partial = sign(
        sign(unsigned, 0),
        1,
        missing === "stake" ? "payment" : "stake",
      );
      expect(verifiedWitnessKeyHashes(partial).size).toBe(3);
      const status = await transactionReadiness(
        partial,
        true,
        provider,
        0,
        wallet,
      );
      expect(status).toMatchObject({
        ready: false,
        nativeSatisfied: false,
        missingKeyHashes: [],
        nativeIssue: expect.stringContaining(missing),
      });
      const complete = sign(partial, 1, missing);
      expect(resolveTxHash(complete)).toBe(resolveTxHash(unsigned));
      expectBothScripts(complete);
      expect(
        await transactionReadiness(complete, true, provider, 0, wallet),
      ).toMatchObject({ ready: true, nativeSatisfied: true });
    },
  );

  it.each([
    [0, 1],
    [1, 0],
  ])(
    "submits once at quorum in signer order %i then %i",
    async (first, last) => {
      const unsigned = await withdrawal();
      const provider = {
        fetchAddressUTxOs: async () => [],
        fetchUTxOs: async () => [],
      };
      const proposed = sign(unsigned, first);
      expect(
        (
          await transactionReadiness(
            proposed,
            shouldSubmitMultisigTx(wallet, 1),
            provider,
            0,
          )
        ).ready,
      ).toBe(false);
      const signed = sign(proposed, last);
      expect(
        (
          await transactionReadiness(
            signed,
            shouldSubmitMultisigTx(wallet, 2),
            provider,
            0,
          )
        ).ready,
      ).toBe(true);
      const submitTx = jest.fn(async (hex: string) => {
        expectBothScripts(hex);
        return resolveTxHash(hex);
      });
      const result = await submitTxWithScriptRecovery({
        txHex: signed,
        submitter: { submitTx },
        appWallet: wallet,
        network: 0,
      });
      expect(result).toMatchObject({
        repaired: false,
        txHash: resolveTxHash(unsigned),
      });
      expect(submitTx).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    "repairs exactly the missing Conway scripts (legacy witness = %s)",
    async (legacy) => {
      const signed = sign(sign(await withdrawal(), 0), 1);
      const prior = legacy
        ? buildLegacyStylePaymentScriptCbor(wallet, 0)!
        : wallet.scriptCbor;
      const broken = replaceNativeScriptWitness(signed, prior);
      const missing = legacy ? [paymentHash, stakeHash] : [stakeHash];
      const failure = (kind: string, hashes: string[]) =>
        kind +
        "ScriptWitnessesUTXOW (NonEmptySet (fromList [" +
        hashes.map((h) => 'ScriptHash "' + h + '"').join(",") +
        "]))";
      const error = new Error(
        JSON.stringify({
          error: [
            failure("Missing", missing),
            ...(legacy
              ? [failure("Extraneous", [scriptHashFromCbor(prior)!])]
              : []),
          ],
        }),
      );
      const submitTx = jest
        .fn(async (hex: string) => resolveTxHash(hex))
        .mockRejectedValueOnce(error);
      const result = await submitTxWithScriptRecovery({
        txHex: broken,
        submitter: { submitTx },
        appWallet: wallet,
        network: 0,
      });
      expect(result.repaired).toBe(true);
      expect(result.txHash).toBe(resolveTxHash(signed));
      expectBothScripts(result.txHex);
      expect(submitTx).toHaveBeenCalledTimes(2);
    },
  );
});
