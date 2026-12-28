import { type DbWalletWithLegacy, type Wallet } from "@/types/wallet";
import {
  deserializeAddress,
  type NativeScript,
  resolveNativeScriptHash,
  resolvePaymentKeyHash,
  resolveScriptHashDRepId,
  serializeNativeScript,
  serializeRewardAddress,
} from "@meshsdk/core";
import { getDRepIds } from "@meshsdk/core-cst";
import { type MultisigKey, MultisigWallet, stakeKeyHash, buildNativeScript } from "@/utils/multisigSDK";
import { normalizeStakeAddress } from "@/utils/addressCompatibility";
import { usesPaymentAddress, copyWalletMetadata, paymentScriptMode } from "./walletAddressMode";
import {
  addressFromPaymentCbor,
  decodeNativeScriptFromCbor,
  buildPaymentSigScriptsFromAddresses,
  decodedToNativeScript,
  normalizeHex,
  scriptHashFromCbor,
} from "@/utils/nativeScriptUtils";

function addressToNetwork(address: string): number {
  return address.includes("test") ? 0 : 1;
}

function resolveWalletNetwork(wallet: DbWalletWithLegacy, network?: number): number {
  if (network !== undefined) {
    return network;
  }

  if (wallet.signersAddresses.length > 0) {
    return addressToNetwork(wallet.signersAddresses[0]!);
  }

  if (wallet.signersStakeKeys && wallet.signersStakeKeys.length > 0) {
    const stakeAddr = wallet.signersStakeKeys.find((s) => !!s);
    if (stakeAddr) {
      return addressToNetwork(normalizeStakeAddress(stakeAddr));
    }
  }

  // Default to mainnet when we cannot infer from stored addresses.
  return 1;
}

function buildPaymentSigScripts(
  wallet: DbWalletWithLegacy,
): Array<{ type: "sig"; keyHash: string }> {
  return buildPaymentSigScriptsFromAddresses(
    wallet.signersAddresses,
    (addr) => {
      if (process.env.NODE_ENV === "development") {
        console.warn("Invalid payment address in buildWallet:", addr);
      }
    },
  );
}

function buildNativeScriptFromPaymentSigners(
  wallet: DbWalletWithLegacy,
  validScripts: Array<{ type: "sig"; keyHash: string }>,
): NativeScript {
  const nativeScript = {
    type: (wallet.type as "all" | "any" | "atLeast") || "atLeast",
    scripts: validScripts,
  } as NativeScript;
  if (nativeScript.type === "atLeast") {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - Mesh NativeScript "atLeast" variant requires "required".
    nativeScript.required = wallet.numRequiredSigners!;
  }
  return nativeScript;
}

function buildDRepIdFromScript(nativeScript: NativeScript): string {
  const dRepIdCip105 = resolveScriptHashDRepId(
    resolveNativeScriptHash(nativeScript),
  );
  const drepids = getDRepIds(dRepIdCip105);
  return drepids.cip129;
}

function resolveSummonScriptCbors(args: {
  address: string;
  paymentScript?: string | null;
  stakeScript?: string | null;
}): { paymentScriptCbor?: string; stakeScriptCbor?: string } {
  const paymentScript = args.paymentScript?.trim() || undefined;
  const stakeScript = args.stakeScript?.trim() || undefined;

  if (!paymentScript && !stakeScript) {
    return {};
  }

  const paymentScriptHash = scriptHashFromCbor(paymentScript);
  const stakeScriptHash = scriptHashFromCbor(stakeScript);

  let addressScriptHash: string | undefined;
  try {
    const parsed = deserializeAddress(args.address) as {
      scriptHash?: string;
      scriptCredentialHash?: string;
    };
    addressScriptHash = normalizeHex(
      parsed.scriptHash || parsed.scriptCredentialHash,
    );
  } catch {
    addressScriptHash = undefined;
  }

  if (addressScriptHash) {
    if (paymentScriptHash === addressScriptHash) {
      return { paymentScriptCbor: paymentScript, stakeScriptCbor: stakeScript };
    }
    if (stakeScriptHash === addressScriptHash) {
      return { paymentScriptCbor: stakeScript, stakeScriptCbor: paymentScript };
    }
  }

  return { paymentScriptCbor: paymentScript, stakeScriptCbor: stakeScript };
}

/**
 * Determines the wallet type based on its structure.
 * 
 * - Type 2 (Summon): Has rawImportBodies.multisig
 * - Type 0 (Legacy): No stake keys, no stake credential hash, no DRep keys
 * - Type 1 (SDK): Everything else (built using multisig SDK)
 */
export type WalletType = 'legacy' | 'sdk' | 'summon';

function hasNonEmptyEntries(values?: string[] | null): boolean {
  return !!values?.some((value) => value.trim().length > 0);
}

/** Older explicit scripts predate the import marker. A single signature or a
 * nested policy cannot be reconstructed from a flat list of participants. */
function scriptMode(wallet: DbWalletWithLegacy) {
  const mode = paymentScriptMode(wallet);
  if (mode || !wallet.scriptCbor || wallet.rawImportBodies?.multisig) return mode;
  try {
    const script = decodeNativeScriptFromCbor(wallet.scriptCbor);
    if (!("scripts" in script) || script.scripts.some(child => child.type !== "sig"))
      return "stored";
  } catch {
    // Some historical rows only have the signer list.
  }
  return undefined;
}

export function getWalletType(wallet: DbWalletWithLegacy): WalletType {
  if (wallet.rawImportBodies?.multisig) return 'summon';

  if (paymentScriptMode(wallet) === "sorted") return 'sdk';

  // Legacy: only payment keys (no stake keys, no DRep keys)
  // External stake credential hash doesn't make it SDK - it's still legacy if only payment keys
  const hasStakeKeys = hasNonEmptyEntries(wallet.signersStakeKeys);
  const hasDRepKeys = hasNonEmptyEntries(wallet.signersDRepKeys);
  if (!hasStakeKeys && !hasDRepKeys) return 'legacy';

  return 'sdk';
}

/**
 * Builds a MultisigWallet instance for SDK wallets (Type 1) only.
 * Returns undefined for Legacy (Type 0) and Summon (Type 2) wallets.
 */
export function buildMultisigWallet(
  wallet: DbWalletWithLegacy,
  network?: number,
): MultisigWallet | undefined {
  const walletType = getWalletType(wallet);

  // Only build MultisigWallet for SDK wallets
  if (walletType !== 'sdk') {
    return undefined;
  }

  const keys: MultisigKey[] = [];
  const resolvedNetwork = resolveWalletNetwork(wallet, network);

  // Add payment keys (role 0)
  if (wallet.signersAddresses.length > 0) {
    wallet.signersAddresses.forEach((addr, i) => {
      if (addr) {
        try {
          const paymentHash = resolvePaymentKeyHash(addr);
          keys.push({
            keyHash: paymentHash,
            role: 0,
            name: wallet.signersDescriptions[i] || "",
          });
        } catch (e) {
          if (process.env.NODE_ENV === "development") {
            console.warn(`Invalid payment address at index ${i}:`, addr);
          }
        }
      }
    });
  }

  // Add staking keys (role 2)
  const paymentOnly = usesPaymentAddress(wallet);
  if (!paymentOnly && wallet.signersStakeKeys?.length) {
    wallet.signersStakeKeys.forEach((stakeKey, i) => {
      if (stakeKey) {
        try {
          keys.push({
            keyHash: stakeKeyHash(stakeKey),
            role: 2,
            name: wallet.signersDescriptions[i] || "",
          });
        } catch (e) {
          console.warn(`Invalid stake address at index ${i}:`, stakeKey);
        }
      }
    });
  }

  // Add DRep keys (role 3)
  if (wallet.signersDRepKeys && wallet.signersDRepKeys.length > 0) {
    wallet.signersDRepKeys.forEach((dRepKey, i) => {
      if (dRepKey) {
        try {
          keys.push({
            keyHash: dRepKey,
            role: 3,
            name: wallet.signersDescriptions[i] || "",
          });
        } catch (e) {
          console.warn(`Invalid dRep key at index ${i}:`, dRepKey);
        }
      }
    });
  }

  if (keys.length === 0 && !wallet.stakeCredentialHash) {
    console.warn(
      "buildMultisigWallet: no valid keys and no stakeCredentialHash provided",
      wallet,
    );
    return undefined;
  }

  const stakeCredentialHash = wallet.stakeCredentialHash ?? undefined;
  const mode = scriptMode(wallet);
  const hasFullStake = keys.filter(k => k.role === 2).length === keys.filter(k => k.role === 0).length;
  const originalPayment = mode === "stored"
    ? decodedToNativeScript(decodeNativeScriptFromCbor(wallet.scriptCbor))
    : !mode && !hasFullStake
      ? buildNativeScriptFromPaymentSigners(wallet, buildPaymentSigScripts(wallet))
      : undefined;
  const multisigWallet = new MultisigWallet(
    wallet.name,
    keys,
    wallet.description ?? "",
    wallet.numRequiredSigners ?? 1,
    resolvedNetwork,
    stakeCredentialHash,
    (wallet.type as "all" | "any" | "atLeast") ?? "atLeast",
    originalPayment,
    mode === "stored" ? wallet.scriptCbor : undefined,
  );
  return multisigWallet;
}

/**
 * Builds a Wallet instance based on the wallet type.
 * 
 * - Type 2 (Summon): Uses rawImportBodies data as-is
 * - Type 0 (Legacy): Builds native script directly from payment keys in input order
 * - Type 1 (SDK): Uses MultisigWallet for all operations
 */
export function buildWallet(
  wallet: DbWalletWithLegacy,
  network: number,
): Wallet {
  if (!wallet) {
    throw new Error("buildWallet: wallet is required");
  }

  const walletType = getWalletType(wallet);

  // Type 2 (Summon): Use rawImportBodies data as-is
  if (walletType === 'summon') {
    const multisig = wallet.rawImportBodies?.multisig;
    if (!multisig) {
      throw new Error("rawImportBodies.multisig is required for Summon wallets");
    }

    // Always use stored address from rawImportBodies
    const address = multisig.address;
    if (!address) {
      throw new Error("rawImportBodies.multisig.address is required");
    }

    const { paymentScriptCbor, stakeScriptCbor } = resolveSummonScriptCbors({
      address,
      paymentScript: multisig.payment_script,
      stakeScript: multisig.stake_script,
    });

    // Always use the scriptCbor from metadata if available. This is CRITICAL
    // for backward compatibility with wallets created with "unordered CBOR lists".
    // Re-deriving the address from a canonicalized script would change the hash
    // and break existing wallets.
    const scriptCbor = paymentScriptCbor;
    if (!scriptCbor) {
      throw new Error("A valid payment script is required in rawImportBodies.multisig");
    }

    // Decode actual script structure from stored CBOR for display/inspection.
    // The scriptCbor itself (used for address derivation and signing) remains unchanged.
    const scriptType = (wallet.type as "all" | "any" | "atLeast") ?? "atLeast";
    let nativeScript: NativeScript;
    try {
      const decoded = decodeNativeScriptFromCbor(scriptCbor);
      nativeScript = decodedToNativeScript(decoded);
    } catch {
      // Fallback to placeholder if decoding fails
      nativeScript = scriptType === "atLeast"
        ? {
          type: "atLeast",
          required: wallet.numRequiredSigners ?? 1,
          scripts: [],
        }
        : {
          type: scriptType,
          scripts: [],
        };
    }

    // For rawImportBodies wallets, dRepId cannot be easily derived from stored CBOR
    // Set to empty string - it can be derived later if needed from the actual script
    const dRepId = "";

    // Capability logic for Summon
    // Staking is enabled if a stake script is present
    const canStake = !!stakeScriptCbor;
    const stakeScriptHash = stakeScriptCbor ? scriptHashFromCbor(stakeScriptCbor) : undefined;
    const stakeAddress = stakeScriptHash
      ? serializeRewardAddress(
        stakeScriptHash,
        true,
        network as 0 | 1
      )
      : undefined;

    return {
      ...wallet,
      scriptCbor,
      nativeScript,
      address,
      dRepId,
      stakeScriptCbor,
      capabilities: {
        canStake,
        // TODO: flip once Summon exports a DRep script. Summon's
        // rawImportBodies.multisig carries only payment_script and
        // stake_script, so there is nothing to derive a DRep credential from —
        // `dRepId` above is empty for the same reason. See the review thread on
        // https://github.com/MeshJS/multisig/pull/212 before changing this.
        canVote: false,
        address,
        stakeAddress,
        dRepId: dRepId || undefined,
      },
    };
  }

  // Type 0 (Legacy): Build native script directly from payment keys in input order
  if (walletType === 'legacy') {
    const stored = scriptMode(wallet) === "stored";
    const validScripts = buildPaymentSigScripts(wallet);

    if (!stored && validScripts.length === 0) {
      console.error("buildWallet: No valid payment addresses found");
      throw new Error("Failed to build wallet: No valid payment addresses");
    }

    const nativeScript = stored
      ? decodedToNativeScript(decodeNativeScriptFromCbor(wallet.scriptCbor))
      : buildNativeScriptFromPaymentSigners(wallet, validScripts);

    // Build address from payment script with external stake credential hash if available
    // Legacy wallets can have external stake key hash but no individual stake keys
    const payment = serializeNativeScript(nativeScript, wallet.stakeCredentialHash ?? undefined, network);
    const address = stored
      ? addressFromPaymentCbor(wallet.scriptCbor, network, wallet.stakeCredentialHash ?? undefined)
      : payment.address;

    const dRepIdCip129 = buildDRepIdFromScript(nativeScript);

    return {
      ...wallet,
      scriptCbor: stored ? wallet.scriptCbor : payment.scriptCbor ?? wallet.scriptCbor,
      nativeScript,
      address,
      dRepId: dRepIdCip129,
      capabilities: {
        canStake: false,
        canVote: false,
        address,
        dRepId: dRepIdCip129,
      },
    };
  }

  // Type 1 (SDK): Use MultisigWallet for all operations
  const signersStakeKeys = (wallet.signersStakeKeys ?? []).map(normalizeStakeAddress);
  const mWallet = buildMultisigWallet(wallet, network);
  if (!mWallet) throw new Error("Failed to build Multisig Wallet");
  const paymentOnly = usesPaymentAddress(wallet);
  const mode = scriptMode(wallet);
  const nativeScript = mWallet.buildScript(0);
  if (!nativeScript) throw new Error("Missing payment script");
  const { address, scriptCbor } = mWallet.getScript();
  const canStake = mWallet.stakingEnabled();
  const dRepId = mWallet.getDRepId() || buildDRepIdFromScript(nativeScript);
  let stakingUpgradeAddress: string | undefined;
  if (paymentOnly && !wallet.stakeCredentialHash && mode !== "stored") {
    const rawImportBodies = copyWalletMetadata(wallet);
    delete rawImportBodies.paymentOnly;
    const candidate = buildMultisigWallet({ ...wallet, signersStakeKeys, rawImportBodies }, network);
    if (candidate?.stakingEnabled()) stakingUpgradeAddress = candidate.getScript().address;
  }
  const routes = historicalPaymentRoutes(wallet, network, address, stakingUpgradeAddress);
  return {
    ...wallet,
    signersStakeKeys,
    rawImportBodies: paymentOnly ? Object.assign(copyWalletMetadata(wallet), { paymentOnly: true }) : wallet.rawImportBodies,
    scriptCbor: scriptCbor ?? wallet.scriptCbor,
    stakeScriptCbor: canStake ? mWallet.getStakingScript() : undefined,
    nativeScript,
    address,
    dRepId,
    capabilities: {
      canStake,
      stakingUpgradeAddress,
      originalAddress: routes[0]?.address,
      alternateAddresses: routes.map(route => route.address),
      canVote: mWallet.drepEnabled(),
      address,
      stakeAddress: canStake ? mWallet.getStakeAddress() : undefined,
      dRepId,
    },
  };
}

/** Before the fix, creation and Deposit could expose different enterprise addresses.
 * Only consider scripts independently reconstructed from the exact same signer policy. */
export function historicalPaymentRoutes(wallet: DbWalletWithLegacy, network: number, active: string, stakingPreview?: string) {
  const mode = scriptMode(wallet);
  if (getWalletType(wallet) !== "sdk" || mode === "stored" || wallet.stakeCredentialHash ||
      (mode === "sorted" && !wallet.rawImportBodies?.upgradedFromPayment)) return [];
  const keys = buildPaymentSigScripts(wallet);
  if (!keys.length || keys.length !== wallet.signersAddresses.length) return [];
  const input = buildNativeScriptFromPaymentSigners(wallet, keys);
  const sorted = buildNativeScript(keys.map(({ keyHash }) => ({ keyHash, role: 0, name: "" })),
    wallet.numRequiredSigners ?? 1, wallet.type as "all" | "any" | "atLeast");
  const routes = new Map<string, string>();
  for (const script of mode === "sorted" ? [sorted] : [input, sorted]) {
    const {address, scriptCbor} = serializeNativeScript(script, undefined, network);
    if (address !== active && scriptCbor) routes.set(address, scriptCbor);
  }
  // Hex normalization could have exposed the sorted base address before
  // compatibility handling was added. Check that address too for those rows.
  if (!mode && stakingPreview && stakingPreview !== active &&
      wallet.signersStakeKeys.some(key => normalizeStakeAddress(key) !== key)) {
    const { scriptCbor } = serializeNativeScript(sorted, undefined, network);
    if (scriptCbor) routes.set(stakingPreview, scriptCbor);
  }
  return [...routes].map(([address, scriptCbor]) => ({address,scriptCbor}));
}
