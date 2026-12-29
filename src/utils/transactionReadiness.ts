import { csl } from "@meshsdk/core-csl";
import { resolveTxHash } from "@meshsdk/core-cst";
import { deserializeAddress } from "@meshsdk/core";
import { collateralRefs, inspectCollateral } from "@/lib/tx-draft/collateral";
import {
  utxoRefKey,
  type ScriptInputProvider,
} from "@/lib/tx-draft/resolve-script-inputs";
import {
  collectSigKeyHashes,
  decodeNativeScriptFromCsl,
  normalizeCborHex,
  scriptHashFromCbor,
  type DecodedNativeScript,
} from "./nativeScriptUtils";

export function verifiedWitnessKeyHashes(txHex: string): Set<string> {
  const witnesses = csl.Transaction.from_hex(txHex).witness_set().vkeys();
  const hash = Buffer.from(resolveTxHash(txHex), "hex");
  const keys = new Set<string>();
  for (let i = 0; i < (witnesses?.len() ?? 0); i++) {
    const witness = witnesses!.get(i);
    const pub = witness.vkey().public_key();
    if (pub.verify(hash, witness.signature())) keys.add(pub.hash().to_hex());
  }
  return keys;
}

export function hasVerifiedPaymentWitness(
  txHex: string,
  address: string,
): boolean {
  return verifiedWitnessKeyHashes(txHex).has(
    deserializeAddress(address).pubKeyHash,
  );
}

export function requiredSignerKeyHashes(txHex: string): string[] {
  const signers = csl.Transaction.from_hex(txHex).body().required_signers();
  return Array.from({ length: signers?.len() ?? 0 }, (_, i) =>
    signers!.get(i).to_hex(),
  );
}

type WalletScripts = {
  scriptCbor?: string | null;
  stakeScriptCbor?: string | null;
};

// Classify by the actual transaction credentials, independent of signer order
// and of whether a wallet uses separate payment and staking keys.
function stakingScriptHashes(body: csl.TransactionBody) {
  const hashes = new Set<string>();
  const rewards = body.withdrawals()?.keys();
  for (let i = 0; i < (rewards?.len() ?? 0); i++) {
    const hash = rewards!.get(i).payment_cred().to_scripthash()?.to_hex();
    if (hash) hashes.add(hash);
  }
  const certs = body.certs();
  for (let i = 0; i < (certs?.len() ?? 0); i++) {
    const cert = certs!.get(i);
    if (!cert.has_required_script_witness()) continue;
    const stake =
      cert.as_stake_deregistration() ??
      cert.as_stake_delegation() ??
      cert.as_vote_delegation() ??
      cert.as_stake_and_vote_delegation() ??
      cert.as_vote_registration_and_delegation() ??
      cert.as_stake_registration_and_delegation() ??
      cert.as_stake_vote_registration_and_delegation() ??
      cert.as_stake_registration();
    const hash = stake?.stake_credential().to_scripthash()?.to_hex();
    if (hash) hashes.add(hash);
  }
  return hashes;
}

/** Resolve the collateral owner from the original body's references, including legacy proxy transactions. */
export async function transactionReadiness(
  txHex: string,
  authorized: boolean,
  provider: ScriptInputProvider,
  network: number,
  wallet?: WalletScripts,
) {
  const tx = csl.Transaction.from_hex(txHex);
  const required = new Set(requiredSignerKeyHashes(txHex));
  const collateral = [];
  for (const ref of collateralRefs(txHex)) {
    const historical = (
      await provider.fetchUTxOs(ref.txHash, ref.outputIndex)
    ).find((u) => utxoRefKey(u.input) === utxoRefKey(ref));
    if (!historical)
      throw new Error(
        "Cannot resolve the recorded collateral owner. Check the network and retry.",
      );
    const live = (
      await provider.fetchAddressUTxOs(historical.output.address)
    ).find(
      (u) =>
        utxoRefKey(u.input) === utxoRefKey(ref) &&
        u.output.address === historical.output.address,
    );
    if (!live)
      throw new Error(
        "Recorded collateral is no longer unspent. Rebuild and collect new signatures.",
      );
    const candidate = inspectCollateral(live, network);
    required.add(candidate.ownerKeyHash);
    collateral.push(candidate);
  }
  const keys = verifiedWitnessKeyHashes(txHex);
  const missingKeyHashes = [...required].filter((key) => !keys.has(key));
  const native = checkNativeScripts(tx, keys, wallet);
  return {
    ready:
      authorized && native.nativeSatisfied && missingKeyHashes.length === 0,
    missingKeyHashes,
    collateral,
    ...native,
  };
}

/** Local check for pending cards and supplemental signatures. No provider reads. */
export function nativeScriptReadiness(txHex: string, wallet?: WalletScripts) {
  return checkNativeScripts(
    csl.Transaction.from_hex(txHex),
    verifiedWitnessKeyHashes(txHex),
    wallet,
  );
}

function checkNativeScripts(
  tx: csl.Transaction,
  keys: Set<string>,
  wallet?: WalletScripts,
) {
  const satisfies = (script: DecodedNativeScript): boolean => {
    switch (script.type) {
      case "sig":
        return keys.has(script.keyHash);
      case "all":
        return script.scripts.every(satisfies);
      case "any":
        return script.scripts.some(satisfies);
      case "atLeast":
        return script.scripts.filter(satisfies).length >= script.required;
      case "timelockStart": {
        const start = tx.body().validity_start_interval_bignum();
        return !!start && BigInt(start.to_str()) >= BigInt(script.slot);
      }
      case "timelockExpiry": {
        const end = tx.body().ttl_bignum();
        return !!end && BigInt(end.to_str()) <= BigInt(script.slot);
      }
    }
  };
  // Native scripts have their own thresholds even with no required_signers
  // field and no collateral. Never infer their coverage from the signer count.
  const stakeHashes = stakingScriptHashes(tx.body());
  const scripts = new Map<string, csl.NativeScript>();
  const attached = tx.witness_set().native_scripts();
  for (let i = 0; i < (attached?.len() ?? 0); i++) {
    const script = attached!.get(i);
    scripts.set(script.hash().to_hex(), script);
  }
  // Legacy withdrawals can omit the stake script that submission recovery
  // restores. Check it only when its hash matches the body's credential.
  if (
    wallet?.stakeScriptCbor &&
    [...stakeHashes].some((hash) => !scripts.has(hash))
  ) {
    const stake = csl.NativeScript.from_hex(
      normalizeCborHex(wallet.stakeScriptCbor),
    );
    const hash = stake.hash().to_hex();
    if (stakeHashes.has(hash) && !scripts.has(hash)) scripts.set(hash, stake);
  }

  const issues = new Set<string>();
  const missingStakeKeyHashes = new Set<string>();
  for (const [hash, script] of scripts) {
    const decoded = decodeNativeScriptFromCsl(script);
    if (satisfies(decoded)) continue;
    const missing = collectSigKeyHashes(decoded).filter(
      (key) => !keys.has(key),
    );
    if (!missing.length) {
      issues.add(
        "A native script condition is unmet. Check the transaction validity interval.",
      );
    } else if (stakeHashes.has(hash)) {
      for (const key of missing) missingStakeKeyHashes.add(key);
      issues.add(
        "Missing stake signatures. Ask a signer with a required stake key to reconnect the correct account and sign again.",
      );
    } else if (hash === scriptHashFromCbor(wallet?.scriptCbor)) {
      issues.add(
        "Missing payment signatures. Ask a signer with a required payment key to sign.",
      );
    } else {
      issues.add(
        "Missing native script signatures. Ask a signer with a required key to sign.",
      );
    }
  }
  return {
    nativeSatisfied: issues.size === 0,
    nativeIssue: issues.size ? [...issues].join(" ") : undefined,
    missingStakeKeyHashes: [...missingStakeKeyHashes],
  };
}
