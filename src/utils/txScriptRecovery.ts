import { SubmissionUnknown } from "@/lib/koios/transactions";
import type { NativeScript } from "@meshsdk/core";
import {
  deserializeAddress,
  serializeNativeScript,
} from "@meshsdk/core";
import { csl, deserializeNativeScript } from "@meshsdk/core-csl";
import { resolveTxHash, Transaction, TxCBOR, NativeScript as CstNativeScript, CborSet, HexBlob, VkeyWitness } from "@meshsdk/core-cst";
import type {
  MultisigSubmissionWallet,
  ScriptRecoveryWallet,
  SubmitTxWithRecoveryArgs,
  SubmitTxWithRecoveryResult,
} from "@/types/txSign";
import {
  buildPaymentSigScriptsFromAddresses,
  normalizeHex,
  scriptHashFromCbor,
} from "@/utils/nativeScriptUtils";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function resolveMultisigScripts(rawImportBodies: unknown): {
  paymentScript?: string;
  stakeScript?: string;
} {
  if (!isRecord(rawImportBodies)) {
    return {};
  }

  const multisig = rawImportBodies.multisig;
  if (!isRecord(multisig)) {
    return {};
  }

  const paymentScript = typeof multisig.payment_script === "string"
    ? multisig.payment_script
    : undefined;
  const stakeScript = typeof multisig.stake_script === "string"
    ? multisig.stake_script
    : undefined;

  return { paymentScript, stakeScript };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toLowerCase();
}

function extractErrorMessage(error: unknown): string {
  const e = error as { response?: { data?: { message?: string } }; message?: string };
  const message = e?.response?.data?.message || e?.message || JSON.stringify(error || "");
  return typeof message === "string" ? message : String(message);
}

export function getFirstNativeScriptCborFromTx(txHex: string): string | undefined {
  try {
    const tx = csl.Transaction.from_hex(txHex);
    const nativeScripts = tx.witness_set().native_scripts();
    if (!nativeScripts || nativeScripts.len() === 0) return undefined;
    return bytesToHex(nativeScripts.get(0).to_bytes());
  } catch {
    return undefined;
  }
}

function getNativeScriptWitnessCbors(txHex: string): string[] {
  try {
    const tx = csl.Transaction.from_hex(txHex);
    const nativeScripts = tx.witness_set().native_scripts();
    if (!nativeScripts || nativeScripts.len() === 0) return [];

    const scripts: string[] = [];
    for (let i = 0; i < nativeScripts.len(); i++) {
      scripts.push(bytesToHex(nativeScripts.get(i).to_bytes()));
    }
    return scripts;
  } catch {
    return [];
  }
}

export function replaceNativeScriptWitness(txHex: string, scriptCbor: string): string {
  return setNativeScriptWitnesses(txHex, [scriptCbor]);
}

function dedupeScriptSetByHash(scriptCbors: string[]): string[] {
  const uniqueScripts: string[] = [];
  const seenHashes = new Set<string>();
  const seenCbors = new Set<string>();

  for (const scriptCbor of scriptCbors) {
    const trimmed = scriptCbor.trim();
    if (!trimmed) continue;

    const normalizedCbor = trimmed.toLowerCase();
    if (seenCbors.has(normalizedCbor)) continue;

    const scriptHash = scriptHashFromCbor(trimmed);
    if (scriptHash && seenHashes.has(scriptHash)) continue;

    seenCbors.add(normalizedCbor);
    if (scriptHash) seenHashes.add(scriptHash);
    uniqueScripts.push(trimmed);
  }

  return uniqueScripts;
}

function setNativeScriptWitnesses(txHex: string, scriptCbors: string[]): string {
  const tx = Transaction.fromCbor(TxCBOR(txHex));
  const witnesses = tx.witnessSet();
  const scripts = dedupeScriptSetByHash(scriptCbors).map((hex) => CstNativeScript.fromCbor(HexBlob(deserializeNativeScript(hex).to_hex())));
  witnesses.setNativeScripts(CborSet.fromCore(scripts.map((script) => script.toCore()), (script) => CstNativeScript.fromCore(script)));
  tx.setWitnessSet(witnesses);
  return tx.toCbor();
}

export function extractMissingScriptHashFromError(error: unknown): string | undefined {
  const hashes = extractMissingScriptHashesFromError(error);
  return hashes[0];
}

function extractScriptHashesFromFailureList(
  message: string,
  failureType: "MissingScriptWitnessesUTXOW" | "ExtraneousScriptWitnessesUTXOW",
): string[] {
  const markerIndex = message.indexOf(failureType);
  if (markerIndex < 0) return [];

  const tail = message.slice(markerIndex);
  // Conway wraps the older (fromList [...]) in (NonEmptySet (...)).
  const listMatch = /^(?:Missing|Extraneous)ScriptWitnessesUTXOW\s*\(\s*(?:NonEmptySet\s*\(\s*)?fromList\s*\[([^\]]*)\]/.exec(tail);
  if (!listMatch?.[1]) return [];

  const hashes = listMatch[1].match(/[0-9a-fA-F]{56}/g) || [];
  return Array.from(new Set(hashes.map((hash) => hash.toLowerCase())));
}

function extractMissingScriptHashesFromError(error: unknown): string[] {
  const message = extractErrorMessage(error);
  const hashes = extractScriptHashesFromFailureList(message, "MissingScriptWitnessesUTXOW");
  if (hashes.length > 0) {
    return hashes;
  }

  const fallbackMatch = /([0-9a-fA-F]{56})/.exec(message);
  return fallbackMatch?.[1] ? [fallbackMatch[1].toLowerCase()] : [];
}

function extractExtraneousScriptHashesFromError(error: unknown): string[] {
  const message = extractErrorMessage(error);
  return extractScriptHashesFromFailureList(message, "ExtraneousScriptWitnessesUTXOW");
}

function hasMissingScriptWitnessFailure(error: unknown): boolean {
  return extractErrorMessage(error).includes("MissingScriptWitnessesUTXOW");
}

function hasIrrecoverableInputFailure(error: unknown): boolean {
  const message = extractErrorMessage(error);
  return message.includes("BadInputsUTxO");
}

function hasValueNotConservedFailure(error: unknown): boolean {
  return extractErrorMessage(error).includes("ValueNotConservedUTxO");
}

function hasInvalidWitnessFailure(error: unknown): boolean {
  return extractErrorMessage(error).includes("InvalidWitnessesUTXOW");
}

function hasPPViewHashMismatch(error: unknown): boolean {
  return extractErrorMessage(error).includes("PPViewHashesDontMatch");
}

function extractInvalidWitnessVKeys(error: unknown): string[] {
  const message = extractErrorMessage(error);
  const markerIndex = message.indexOf("InvalidWitnessesUTXOW");
  if (markerIndex < 0) return [];
  const tail = message.slice(markerIndex);
  const matches = tail.matchAll(/VerKeyEd25519DSIGN\s+"([0-9a-fA-F]+)"/g);
  return Array.from(matches, (m) => m[1]!.toLowerCase());
}

function removeVKeyWitnessesByPublicKey(
  txHex: string,
  publicKeysToRemove: Set<string>,
): string {
  const tx = Transaction.fromCbor(TxCBOR(txHex));
  const witnessSet = tx.witnessSet();
  const existingVkeys = witnessSet.vkeys();
  if (!existingVkeys) return txHex;
  witnessSet.setVkeys(CborSet.fromCore([...existingVkeys.values()].map((witness) => witness.toCore()).filter(([pub]) => !publicKeysToRemove.has(String(pub).toLowerCase())), (witness) => VkeyWitness.fromCore(witness)));
  tx.setWitnessSet(witnessSet);
  return tx.toCbor();
}

function buildStaleInputError(error: unknown): Error {
  const original = extractErrorMessage(error);
  return new Error(
    "Transaction inputs are no longer available on chain. Please rebuild and re-collect signatures for this transaction. " +
      `Original submit error: ${original}`,
  );
}

function buildValueNotConservedError(error: unknown): Error {
  const original = extractErrorMessage(error);
  return new Error(
    "Transaction value is not balanced (ValueNotConservedUTxO). This usually means inputs do not cover outputs + fees + deposits (for example, stake registration deposit). " +
      "Please rebuild the transaction with sufficient ADA inputs and re-collect signatures. " +
      `Original submit error: ${original}`,
  );
}

export function buildLegacyStylePaymentScriptCbor(
  appWallet: ScriptRecoveryWallet,
  network: number,
): string | undefined {
  if (!appWallet?.signersAddresses?.length) return undefined;
  try {
    const scripts = buildPaymentSigScriptsFromAddresses(appWallet.signersAddresses);

    if (scripts.length === 0) return undefined;

    const script: NativeScript =
      appWallet.type === "atLeast"
        ? {
            type: "atLeast",
            required: appWallet.numRequiredSigners ?? 1,
            scripts,
          }
        : {
            type: appWallet.type as "all" | "any",
            scripts,
          };

    return serializeNativeScript(script, undefined, network, true).scriptCbor;
  } catch {
    return undefined;
  }
}

export function buildSerializedNativeScriptCbor(
  appWallet: ScriptRecoveryWallet,
  network: number,
): string | undefined {
  if (!appWallet?.nativeScript) return undefined;
  try {
    return serializeNativeScript(appWallet.nativeScript, undefined, network, true)
      .scriptCbor;
  } catch {
    return undefined;
  }
}

export function resolveExpectedPaymentScriptCbor(
  appWallet: ScriptRecoveryWallet,
  network?: number,
): string | undefined {
  const { paymentScript, stakeScript } = resolveMultisigScripts(
    appWallet.rawImportBodies,
  );
  const candidatePayment = paymentScript?.trim();
  const candidateStake = stakeScript?.trim();

  let addressScriptHash: string | undefined;
  try {
    if (!appWallet.address) {
      throw new Error("Missing wallet address");
    }
    const parsed = deserializeAddress(appWallet.address) as {
      scriptHash?: string;
      scriptCredentialHash?: string;
    };
    addressScriptHash = normalizeHex(
      parsed.scriptHash || parsed.scriptCredentialHash,
    );
  } catch {
    addressScriptHash = undefined;
  }

  const paymentHash = scriptHashFromCbor(candidatePayment);
  const stakeHash = scriptHashFromCbor(candidateStake);
  const walletScriptHash = scriptHashFromCbor(appWallet.scriptCbor);

  if (addressScriptHash) {
    if (paymentHash === addressScriptHash && candidatePayment) {
      return candidatePayment;
    }
    if (stakeHash === addressScriptHash && candidateStake) {
      return candidateStake;
    }
    if (walletScriptHash === addressScriptHash && appWallet.scriptCbor) {
      return appWallet.scriptCbor;
    }
    // Legacy/SDK wallets: the DB-stored scriptCbor can be stale (older
    // serializer, later signer/type edits) while the address is re-derived at
    // runtime from nativeScript — so when none of the stored candidates match,
    // try the runtime-rebuilt script. Reached only for wallets whose submits
    // already fail and get repaired today; wallets with a matching scriptCbor
    // return above, unchanged. (Script CBOR is network-independent; network
    // only affects the derived address, so 0 is a safe default.)
    const rebuiltScript = buildSerializedNativeScriptCbor(appWallet, network ?? 0);
    if (rebuiltScript && scriptHashFromCbor(rebuiltScript) === addressScriptHash) {
      return rebuiltScript;
    }
  }

  return appWallet.scriptCbor;
}

export function shouldSubmitMultisigTx(
  appWallet: MultisigSubmissionWallet,
  signedAddressesCount: number,
): boolean {
  if (appWallet.type === "any") {
    return signedAddressesCount >= 1;
  }
  if (appWallet.type === "atLeast") {
    const required = appWallet.numRequiredSigners ?? 1;
    return signedAddressesCount >= required;
  }
  if (appWallet.type === "all" && typeof appWallet.numRequiredSigners === "number") {
    return signedAddressesCount >= appWallet.numRequiredSigners;
  }
  return signedAddressesCount >= appWallet.signersAddresses.length;
}

function throwIfUnrecoverableSubmitError(error: unknown): void {
  if (hasIrrecoverableInputFailure(error)) {
    throw buildStaleInputError(error);
  }
  if (hasValueNotConservedFailure(error)) {
    throw buildValueNotConservedError(error);
  }
}

// The node names the exact missing credentials. Preserve other witnesses (including
// payment scripts on withdrawals) and never try unrelated signer permutations.
function repairNativeScripts(
  txHex: string,
  appWallet: ScriptRecoveryWallet,
  network: number,
  missing: string[],
  extraneous: Set<string>,
): string | undefined {
  if (!missing.length) return;
  const { paymentScript, stakeScript } = resolveMultisigScripts(appWallet.rawImportBodies);
  const available = new Map<string, string>();
  for (const script of [
    appWallet.scriptCbor,
    appWallet.stakeScriptCbor,
    paymentScript,
    stakeScript,
    buildSerializedNativeScriptCbor(appWallet, network),
    buildLegacyStylePaymentScriptCbor(appWallet, network),
  ]) {
    if (!script) continue;
    const hash = scriptHashFromCbor(script);
    if (hash) available.set(hash, script);
  }

  const scripts = getNativeScriptWitnessCbors(txHex).filter(
    (script) => !extraneous.has(scriptHashFromCbor(script) ?? ""),
  );
  for (const hash of missing) {
    const script = available.get(hash);
    if (!script || extraneous.has(hash)) return;
    scripts.push(script);
  }
  const repaired = setNativeScriptWitnesses(txHex, scripts);
  if (repaired === txHex || resolveTxHash(repaired) !== resolveTxHash(txHex)) return;
  return repaired;
}

/**
 * [ballot-witness-diag] Diagnostic only — no behaviour change.
 * Recomputes the body hash of the exact tx we are about to submit and checks
 * every vkey witness against it. Any witness that fails here is signed over a
 * different body encoding than the one reaching the node — the root cause of
 * `InvalidWitnessesUTXOW` on Conway ballot/vote transactions.
 */
export function diagnoseTxWitnesses(txHex: string): {
  bodyHash: string;
  total: number;
  stale: { pubKeyHex: string; keyHashHex: string }[];
} {
  const tx = csl.Transaction.from_hex(txHex);
  // Hash with core-cst (the build serializer) so this matches the body hash the
  // node computes from the submitted bytes — core-csl's calculateTxHash
  // re-serializes the body and would false-flag valid Conway-vote witnesses.
  const bodyHash = resolveTxHash(txHex).toLowerCase();
  const bodyHashBytes = Buffer.from(bodyHash, "hex");
  const vkeys = tx.witness_set().vkeys();
  const total = vkeys ? vkeys.len() : 0;
  const stale: { pubKeyHex: string; keyHashHex: string }[] = [];
  for (let i = 0; i < total; i++) {
    const w = vkeys!.get(i);
    const pk = w.vkey().public_key();
    if (!pk.verify(bodyHashBytes, w.signature())) {
      stale.push({
        pubKeyHex: bytesToHex(pk.as_bytes()),
        keyHashHex: bytesToHex(pk.hash().to_bytes()),
      });
    }
  }
  return { bodyHash, total, stale };
}

export async function submitTxWithScriptRecovery({
  txHex,
  submitter,
  appWallet,
  network,
}: SubmitTxWithRecoveryArgs): Promise<SubmitTxWithRecoveryResult> {
  try {
    try {
      const diag = diagnoseTxWitnesses(txHex);
      if (diag.stale.length > 0) {
        console.warn(
          "[ballot-witness-diag] vkey witness(es) do NOT verify against the submit body — node will reject with InvalidWitnessesUTXOW",
          {
            submitBodyHash: diag.bodyHash,
            totalWitnesses: diag.total,
            staleWitnesses: diag.stale,
          },
        );
      }
    } catch (diagError) {
      console.warn("[ballot-witness-diag] pre-submit diagnostic failed", diagError);
    }

    const txHash = await submitter.submitTx(txHex);
    return { txHash, txHex, repaired: false };
  } catch (submitError) {
    if (submitError instanceof SubmissionUnknown) throw submitError;
    console.warn(
      "[tx-submit-recovery] initial submit rejected — attempting repair",
      { error: extractErrorMessage(submitError) },
    );

    throwIfUnrecoverableSubmitError(submitError);

    if (hasPPViewHashMismatch(submitError)) {
      throw new Error(
        "Transaction rejected: scriptIntegrityHash mismatch (PPViewHashesDontMatch). " +
        "The Plutus V3 cost model used at build time does not match the current node. " +
        "This transaction cannot be repaired — it must be rebuilt. " +
        "Original error: " + String(submitError),
      );
    }

    if (hasInvalidWitnessFailure(submitError)) {
      const invalidVKeys = extractInvalidWitnessVKeys(submitError);
      if (invalidVKeys.length > 0) {
        const repairedTx = removeVKeyWitnessesByPublicKey(
          txHex,
          new Set(invalidVKeys),
        );
        try {
          const txHash = await submitter.submitTx(repairedTx);
          console.warn(
            "[tx-submit-recovery] submit succeeded after removing invalid vkey witnesses",
            { removedPubKeys: invalidVKeys, txHash },
          );
          return { txHash, txHex: repairedTx, repaired: true };
        } catch (retryError) {
          if (retryError instanceof SubmissionUnknown) throw retryError;
          throwIfUnrecoverableSubmitError(retryError);
        }
      }
    }

    if (!appWallet || network === undefined) {
      throw submitError;
    }

    if (!hasMissingScriptWitnessFailure(submitError)) {
      throw submitError;
    }

    const repairedTx = repairNativeScripts(
      txHex,
      appWallet,
      network,
      extractMissingScriptHashesFromError(submitError),
      new Set(extractExtraneousScriptHashesFromError(submitError)),
    );
    if (!repairedTx) throw submitError;
    try {
      const txHash = await submitter.submitTx(repairedTx);
      return { txHash, txHex: repairedTx, repaired: true };
    } catch (retryError) {
      if (retryError instanceof SubmissionUnknown) throw retryError;
      throwIfUnrecoverableSubmitError(retryError);
      if (/FeeTooSmallUTxO|ScriptWitnessNotValidatingUTXOW/i.test(extractErrorMessage(retryError))) {
        throw new Error("The repaired transaction needs a new fee or signatures. Rebuild it and collect signatures again.", { cause: retryError });
      }
      throw retryError;
    }
  }
}
