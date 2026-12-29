/**
 * useWalletFlowState Hook
 * Consolidates ALL shared state management for new-wallet-flow pages
 * Eliminates 300-400 lines of duplicate code from save/create pages
 */

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useRouter } from "next/router";
import { resolvePaymentKeyHash, resolveRewardAddress } from "@meshsdk/core";
import type { MultisigKey } from "@/utils/multisigSDK";
import { MultisigWallet, stakeKeyHash } from "@/utils/multisigSDK";
import type { RawImportBodies } from "@/types/wallet";
import {
  deriveStakeCredentialFromKeys,
  keyHashToEnterpriseAddress,
  stakeCredentialFromAddress,
  verifyScriptCborAddress,
} from "@/utils/cip146Discovery";

import { api } from "@/utils/api";
import { useUserStore } from "@/lib/zustand/user";
import { useSiteStore } from "@/lib/zustand/site";
import { useToast } from "@/hooks/use-toast";
import useUser from "@/hooks/useUser";
import { makeSignerId } from "./signerRows";
import { inviteUrlFor } from "@/utils/inviteUrl";

export interface WalletFlowState {
  // Core wallet data
  name: string;
  setName: React.Dispatch<React.SetStateAction<string>>;
  description: string;
  setDescription: React.Dispatch<React.SetStateAction<string>>;
  usesStored: boolean;
  setUsesStored: React.Dispatch<React.SetStateAction<boolean>>;
  
  // Signers management
  signersAddresses: string[];
  setSignerAddresses: React.Dispatch<React.SetStateAction<string[]>>;
  signersDescriptions: string[];
  setSignerDescriptions: React.Dispatch<React.SetStateAction<string[]>>;
  signersStakeKeys: string[];
  setSignerStakeKeys: React.Dispatch<React.SetStateAction<string[]>>;
  signersDRepKeys: string[];
  setSignerDRepKeys: React.Dispatch<React.SetStateAction<string[]>>;
  // Stable synthetic identifiers for each signer row, parallel to
  // signersAddresses. Used as React `key` so duplicate / empty addresses
  // do not collide and stomp form state on re-render. Never sent to the
  // backend — purely local UI identity.
  signerIds: string[];
  // Optional positional params let callers (e.g. ReviewSignersCard's
  // "Add signer" dialog) push a fully-populated row through the hook so
  // signerIds stays index-aligned with signersAddresses. Called with no
  // args, it appends an empty row (legacy behavior).
  addSigner: (
    address?: string,
    stakeKey?: string,
    drepKey?: string,
    description?: string,
  ) => void;
  removeSigner: (index: number) => void;

  // Signature rules
  numRequiredSigners: number;
  setNumRequiredSigners: React.Dispatch<React.SetStateAction<number>>;
  nativeScriptType: "all" | "any" | "atLeast";
  setNativeScriptType: React.Dispatch<React.SetStateAction<"all" | "any" | "atLeast">>;
  
  // Advanced options
  stakeKey: string;
  setStakeKey: React.Dispatch<React.SetStateAction<string>>;
  removeExternalStakeAndBackfill: () => void;
  
  // UI state
  loading: boolean;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  
  // Computed values
  multisigWallet?: MultisigWallet;
  isValidForSave: boolean;
  isValidForCreate: boolean;
  hasSignerHashInAddresses: boolean;
  hasValidRawImportBodies: boolean;
  /** Fixed-signer draft (e.g. CIP-0146 discovery invite): the signer set
   * and script are fixed on-chain, so signer/rule editing is disabled. */
  lockedSigners: boolean;
  
  // Bypass options
  allowCreateWithHashSigners: boolean;
  setAllowCreateWithHashSigners: React.Dispatch<React.SetStateAction<boolean>>;
  
  // Router info
  router: ReturnType<typeof useRouter>;
  pathIsWalletInvite: boolean;
  walletInviteId?: string;
  
  // Dependencies
  user: ReturnType<typeof useUser>['user'];
  userAddress?: string;
  network: number;
  toast: ReturnType<typeof useToast>['toast'];
  
  // Data
  walletInvite: any;
  
  // Actions
  handleCreateNewWallet: () => Promise<void>;
  handleSaveWallet: () => Promise<void>;
  createNativeScript: () => void;
  
  // Mutations
  mutations: {
    deleteWalletInvite: any;
    createWallet: any;
    createNewWallet: any;
    updateNewWallet: any;
    saveToBackend: any;
  };
  
  // Save callbacks for create page
  handleSaveWalletInfo: (newName: string, newDescription: string) => void;
  handleSaveSigners: (newAddresses: string[], newDescriptions: string[], newStakeKeys: string[], newDRepKeys: string[]) => void;
  handleSaveSignatureRules: (numRequired: number) => void;
  handleSaveAdvanced: (newStakeKey: string, scriptType: "all" | "any" | "atLeast") => void;
}


export function useWalletFlowState(): WalletFlowState {
  const router = useRouter();
  const utils = api.useUtils();
  const [signersAddresses, setSignerAddresses] = useState<string[]>([]);
  const [signersDescriptions, setSignerDescriptions] = useState<string[]>([]);
  const [signersStakeKeys, setSignerStakeKeys] = useState<string[]>([]);
  const [signersDRepKeys, setSignerDRepKeys] = useState<string[]>([]);
  const [signerIds, setSignerIds] = useState<string[]>([]);
  const [numRequiredSigners, setNumRequiredSigners] = useState<number>(1);
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [usesStored, setUsesStored] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [nativeScriptType, setNativeScriptType] = useState<"all" | "any" | "atLeast">("atLeast");
  const [stakeKey, setStakeKey] = useState<string>("");
  const [allowCreateWithHashSigners, setAllowCreateWithHashSigners] = useState<boolean>(false);
  
  // Dependencies
  const userAddress = useUserStore((state) => state.userAddress);
  const { user } = useUser();
  const network = useSiteStore((state) => state.network);
  const { toast } = useToast();
  
  // Router logic
  const pathIsWalletInvite = router.pathname == "/wallets/new-wallet/[id]" || router.pathname == "/wallets/review/[id]" || router.pathname == "/wallets/new-wallet-flow/create/[id]";
  const walletInviteId = pathIsWalletInvite ? (router.query.id as string) : undefined;

  // MultisigWallet computation (identical from both pages)
  const multisigWallet = useMemo(() => {
    const keys: MultisigKey[] = [];
    if (signersAddresses.length === 0) return;

    if (signersAddresses.length > 0) {
      signersAddresses.forEach((addr, i) => {
        if (addr) {
          try {
            const paymentHash = resolvePaymentKeyHash(addr);
            keys.push({
              keyHash: paymentHash,
              role: 0,
              name: signersDescriptions[i] ?? "",
            });
          } catch {
            // Invalid payment address at index
          }
        }
      });
    }

    // Only add individual signer stake keys if no external stake credential
    if (!stakeKey && signersStakeKeys.length > 0) {
      signersStakeKeys.forEach((stakeKey, i) => {
        if (stakeKey) {
          try {
            keys.push({
              keyHash: stakeKeyHash(stakeKey),
              role: 2,
              name: signersDescriptions[i] ?? "",
            });
          } catch {
            // Invalid stake address at index
          }
        }
      });
    }

    // Add DRep keys
    if (signersDRepKeys.length > 0) {
      signersDRepKeys.forEach((drepKey, i) => {
        if (drepKey) {
          try {
            // DRep keys are already key hashes, so we can use them directly
            keys.push({
              keyHash: drepKey,
              role: 3,
              name: signersDescriptions[i] ?? "",
            });
          } catch {
            // Invalid DRep key at index
          }
        }
      });
    }
    
    if (keys.length === 0) return;
    return new MultisigWallet(
      name,
      keys,
      description,
      numRequiredSigners,
      network,
      stakeKey || undefined,
      nativeScriptType,
    );
  }, [
    name,
    description,
    signersAddresses,
    signersStakeKeys,
    signersDRepKeys,
    signersDescriptions,
    numRequiredSigners,
    network,
    stakeKey,
    nativeScriptType,
  ]);

  // API Mutations
  const { mutate: deleteWalletInvite } = api.wallet.deleteNewWallet.useMutation({
    onError: (e) => {
      // Handle error silently
    },
  });

  const { mutate: createWallet } = api.wallet.createWallet.useMutation({
    onSuccess: (data) => {
      if (pathIsWalletInvite) {
        deleteWalletInvite({ walletId: walletInviteId || (Array.isArray(router.query.id) ? router.query.id[0] : router.query.id)! });
      }
      void utils.wallet.getUserWallets.invalidate();
      void utils.wallet.getUserNewWallets.invalidate();
      void utils.wallet.getUserNewWalletsNotOwner.invalidate();
      setLoading(false);
      // Redirect to success page instead of wallets list
      void router.push(`/wallets/new-wallet-flow/ready/${data.id}`);
    },
    onError: (e) => {
      setLoading(false);
      // Handle error silently
    },
  });

  const { mutate: createNewWallet } = api.wallet.createNewWallet.useMutation({
    onSuccess: (data) => {
      setLoading(false);
      void router.push(`/wallets/new-wallet-flow/create/${data.id}`);
      void navigator.clipboard.writeText(
        inviteUrlFor(data.id),
      );
      toast({
        title: "Wallet Saved and invite link copied",
        description:
          "Your wallet has been saved and invite link copied in clipboard",
        duration: 5000,
      });
    },
    onError: (e) => {
      setLoading(false);
      // Handle error silently
    },
  });

  const { mutate: updateNewWallet } = api.wallet.updateNewWallet.useMutation({
    onSuccess: () => {
      setLoading(false);
      toast({
        title: "Wallet Info Updated",
        description: "Your wallet has been saved",
        duration: 5000,
      });
      void router.push("/wallets");
    },
    onError: (e) => {
      setLoading(false);
      // Handle error silently
    },
  });
  
  // Mutation for saving from cards without redirect
  const { mutate: saveToBackend } = api.wallet.updateNewWallet.useMutation({
    onSuccess: () => {
      toast({
        title: "Saved",
        description: "Changes saved successfully",
        duration: 2000,
      });
    },
    onError: (e) => {
      // Handle error with toast
      toast({
        title: "Error",
        description: "Failed to save changes",
        variant: "destructive",
        duration: 3000,
      });
    },
  });

  // Data query
  const { data: walletInvite } = api.wallet.getNewWallet.useQuery(
    { walletId: (walletInviteId || router.query.id) as string },
    {
      enabled: Boolean(walletInviteId || router.query.id),
      // Fixed-signer discovery drafts fill up out-of-band as co-signers
      // claim their slots via the invite link — poll while any 56-hex
      // placeholder slot remains so claims appear without a reload.
      // Polling stops automatically once every slot is claimed.
      refetchInterval: (query) => {
        const data = query.state.data as
          | {
              rawImportBodies?: { lockedSigners?: boolean } | null;
              signersAddresses?: string[];
            }
          | null
          | undefined;
        const isLocked = !!data?.rawImportBodies?.lockedSigners;
        const hasUnclaimed = !!data?.signersAddresses?.some((addr) =>
          /^[0-9a-fA-F]{56}$/.test(addr),
        );
        return isLocked && hasUnclaimed ? 5000 : false;
      },
    },
  );

  // Initialize first signer with current user (only when not loading from wallet invite)
  useEffect(() => {
    if (!user) return;
    
    // For new wallets, initialize everything
    if (!pathIsWalletInvite) {
      setSignerAddresses([user.address]);
      setSignerDescriptions([""]);
      // Only import stake key if no external stake credential is set
      setSignerStakeKeys([stakeKey ? "" : user.stakeAddress]);
      // Import DRep key from user data
      setSignerDRepKeys([(user as any).drepKeyHash || ""]);
      setSignerIds([makeSignerId()]);
    }
  }, [user, stakeKey, pathIsWalletInvite]);

  // Separate effect for populating DRep keys in wallet invites
  const drepKeyPopulatedRef = useRef(false);
  useEffect(() => {
    console.log("DRep key population effect:", {
      hasUser: !!user,
      isWalletInvite: pathIsWalletInvite,
      alreadyPopulated: drepKeyPopulatedRef.current,
      userDrepKey: (user as any)?.drepKeyHash,
      signersDRepKeysLength: signersDRepKeys.length,
      firstDRepKey: signersDRepKeys[0],
      hasWalletInvite: !!walletInvite
    });
    
    if (!user || !pathIsWalletInvite || !walletInvite || drepKeyPopulatedRef.current) return;
    
    // For wallet invites, only populate DRep key if it's empty and user has one
    const userDrepKey = (user as any).drepKeyHash;
    if (userDrepKey && signersDRepKeys.length > 0 && (!signersDRepKeys[0] || signersDRepKeys[0] === "")) {
      console.log("Populating DRep key:", userDrepKey);
      const updatedDRepKeys = [...signersDRepKeys];
      updatedDRepKeys[0] = userDrepKey;
      setSignerDRepKeys(updatedDRepKeys);
      drepKeyPopulatedRef.current = true;
    }
  }, [user, pathIsWalletInvite, walletInvite, signersDRepKeys.length]);

  // Adjust numRequiredSigners if it exceeds the number of signers
  useEffect(() => {
    if (numRequiredSigners > signersAddresses.length && signersAddresses.length > 0) {
      setNumRequiredSigners(signersAddresses.length);
    }
  }, [signersAddresses.length, numRequiredSigners]);

  // Load wallet invite data
  useEffect(() => {
    if (pathIsWalletInvite && walletInvite) {
      console.log("Loading wallet invite data:", walletInvite);
      setName(walletInvite.name);
      setDescription(walletInvite.description ?? "");
      setUsesStored(Boolean((walletInvite as any)?.usesStored));
      setSignerAddresses(walletInvite.signersAddresses);
      setSignerDescriptions(walletInvite.signersDescriptions);
      // Conditionally apply signer stake keys based on CBOR policy
      const paymentCbor = (walletInvite as any)?.paymentCbor || "";
      const stakeCbor = (walletInvite as any)?.stakeCbor || "";
      const hasPayment = !!paymentCbor;
      const hasStake = !!stakeCbor;
      const bothEmpty = !hasPayment && !hasStake;
      const bothHave = hasPayment && hasStake;
      const equal = bothHave && paymentCbor === stakeCbor;
      // Fixed-signer discovery drafts carry claim-contributed stake keys
      // and set paymentCbor without stakeCbor — the payment/stake CBOR
      // policy below would blank them, so load them verbatim instead.
      // (They're verified against the on-chain stake credential at
      // finalization, not trusted here.)
      const isLockedDraft = !!(
        (walletInvite as any)?.rawImportBodies as { lockedSigners?: boolean } | null
      )?.lockedSigners;
      const transferred = (walletInvite.rawImportBodies as RawImportBodies | null)?.source === "wallet-transfer";
      const incomingStakeKeys = isLockedDraft || transferred
        ? (walletInvite.signersStakeKeys || [])
        : equal
          ? []
          : (bothHave || bothEmpty)
            ? (walletInvite.signersStakeKeys || [])
            : [];
      setSignerStakeKeys(incomingStakeKeys);
      setSignerDRepKeys((walletInvite as any).signersDRepKeys ?? []);
      // Keep synthetic ids stable across refetches: only mint new ids
      // for rows that grow the array, trim if it shrinks. Re-minting on
      // every refetch would unmount in-flight description inputs and
      // drop focus / IME state. Mirrors handleSaveSigners' pattern.
      setSignerIds((prev) => {
        const incoming = walletInvite.signersAddresses ?? [];
        if (prev.length === incoming.length) return prev;
        if (prev.length < incoming.length) {
          const next = prev.slice();
          while (next.length < incoming.length) next.push(makeSignerId());
          return next;
        }
        return prev.slice(0, incoming.length);
      });
      setNumRequiredSigners(walletInvite.numRequiredSigners!);
      setStakeKey((walletInvite as any).stakeCredentialHash ?? "");
      setNativeScriptType((walletInvite as any).scriptType ?? "atLeast");
    }
  }, [pathIsWalletInvite, walletInvite]);

  // Utility functions

  function addSigner(
    address = "",
    newStakeKey = "",
    drepKey = "",
    description = "",
  ) {
    // Functional updaters so two synchronous addSigner() calls in the
    // same render append two rows. With closure-reading non-functional
    // setters, both calls would read the same `signersAddresses` and
    // collapse into a single appended row, leaving signerIds.length
    // out of sync with the other arrays.
    const stakeKeyForRow = stakeKey ? "" : newStakeKey;
    setSignerAddresses((arr) => [...arr, address]);
    setSignerDescriptions((arr) => [...arr, description]);
    // Always blank the per-signer stake key when an external stake
    // credential is set, regardless of what was passed in.
    setSignerStakeKeys((arr) => [...arr, stakeKeyForRow]);
    setSignerDRepKeys((arr) => [...arr, drepKey]);
    setSignerIds((arr) => [...arr, makeSignerId()]);
  }

  function removeSigner(index: number) {
    // Functional updaters mirror the Pass 3 fix in addSigner: two
    // synchronous removeSigner() calls in the same render must each
    // see the previous batch's update, otherwise the second call would
    // splice from a stale closure-read array and the five parallel
    // arrays could drift out of alignment.
    setSignerAddresses((arr) => {
      const next = arr.slice();
      next.splice(index, 1);
      return next;
    });
    setSignerDescriptions((arr) => {
      const next = arr.slice();
      next.splice(index, 1);
      return next;
    });
    setSignerStakeKeys((arr) => {
      const next = arr.slice();
      next.splice(index, 1);
      return next;
    });
    setSignerDRepKeys((arr) => {
      const next = arr.slice();
      next.splice(index, 1);
      return next;
    });
    setSignerIds((arr) => {
      const next = arr.slice();
      next.splice(index, 1);
      return next;
    });
  }

  function createNativeScript() {
    setLoading(true);

    // Prefer imported payment CBOR from walletInvite when available
    type WalletInviteExtras = {
      paymentCbor?: string;
      stakeCbor?: string | null;
      rawImportBodies?: RawImportBodies | null;
    };
    const inviteExtras = (walletInvite as unknown as WalletInviteExtras) || {};
    const importedPaymentCbor = inviteExtras.paymentCbor;
    const hasRawImportBodies = !!inviteExtras.rawImportBodies?.multisig;
    
    let scriptCborToUse: string | undefined;

    // For wallets with rawImportBodies, use stored payment script
    if (hasRawImportBodies && inviteExtras.rawImportBodies?.multisig?.payment_script) {
      scriptCborToUse = inviteExtras.rawImportBodies.multisig.payment_script;
    } else if (importedPaymentCbor && importedPaymentCbor.length > 0) {
      scriptCborToUse = importedPaymentCbor;
    } else {
      // For regular wallets, require multisigWallet to derive script
      if (!multisigWallet) {
        setLoading(false);
        throw new Error("Multisig wallet could not be built.");
      }
      const { scriptCbor } = multisigWallet.getScript();
      scriptCborToUse = scriptCbor;
    }

    if (!scriptCborToUse) {
      setLoading(false);
      throw new Error("scriptCbor is undefined");
    }

    let signersAddressesToUse = signersAddresses;
    let signersStakeKeysToUse = signersStakeKeys;
    let signersDRepKeysToUse = signersDRepKeys;
    let stakeCredentialHashToUse: string | undefined =
      stakeKey.length > 0 ? stakeKey : undefined;
    const isLockedDraft = !!inviteExtras.rawImportBodies?.lockedSigners;
    if (isLockedDraft) {
      // Safety assertion for on-chain-discovered wallets: the stored
      // script must still reproduce the exact on-chain address.
      const provenance = inviteExtras.rawImportBodies?.provenance as
        | {
            expectedAddress?: string;
            stakeCredentialHash?: string | null;
            types?: number[];
            participants?: string[];
            recovered?: { stake?: boolean; drep?: boolean };
          }
        | undefined;
      if (
        provenance?.expectedAddress &&
        !verifyScriptCborAddress({
          scriptCbor: scriptCborToUse,
          stakeCredentialHash: stakeKey || null,
          networkId: network,
          expectedAddress: provenance.expectedAddress,
        })
      ) {
        setLoading(false);
        toast({
          title: "Address mismatch",
          description:
            "The reconstructed script no longer matches the on-chain wallet address — refusing to create the wallet.",
          variant: "destructive",
          duration: 10000,
        });
        return;
      }
      // Convert unclaimed 56-hex placeholder slots to derived enterprise
      // addresses so no raw key hashes persist on the final wallet.
      signersAddressesToUse = signersAddresses.map((addr) =>
        /^[0-9a-fA-F]{56}$/.test(addr)
          ? keyHashToEnterpriseAddress(addr.toLowerCase(), network)
          : addr,
      );

      // Stake restoration: claims contributed per-signer stake keys. Only
      // persist them when the derived role-2 script hash equals the
      // wallet's on-chain stake credential — proving the reconstruction is
      // identical to the original SDK wallet. Otherwise fall back to the
      // external stake credential (read-only staking).
      const expectedStakeHash = (
        provenance?.stakeCredentialHash ??
        (provenance?.expectedAddress
          ? stakeCredentialFromAddress(provenance.expectedAddress)
          : undefined) ??
        (stakeKey || undefined)
      )?.toLowerCase();
      const requiredForScripts =
        numRequiredSigners || signersAddressesToUse.length;
      const allStakePresent =
        signersStakeKeys.length === signersAddressesToUse.length &&
        signersStakeKeys.every((k) => k.trim().length > 0);
      const derivedStakeHash = allStakePresent
        ? deriveStakeCredentialFromKeys({
            stakeKeys: signersStakeKeys,
            numRequiredSigners: requiredForScripts,
            scriptType: nativeScriptType,
            networkId: network,
          })
        : undefined;
      const stakeRestored =
        !!derivedStakeHash &&
        !!expectedStakeHash &&
        derivedStakeHash === expectedStakeHash;
      if (stakeRestored) {
        stakeCredentialHashToUse = undefined;
      } else {
        signersStakeKeysToUse = signersStakeKeys.map(() => "");
        if (allStakePresent) {
          toast({
            title: "Staking not restored",
            description:
              "Contributed stake keys couldn't be verified against the on-chain stake credential — the wallet is created with an external stake credential instead.",
            duration: 8000,
          });
        }
      }

      // DRep restoration. When the draft's dRep set was recovered from
      // the registration itself (provenance.recovered.drep), a partial
      // set is the registered truth — some signers legitimately have no
      // role-3 key — so it's persisted as long as every non-empty key is
      // a registration participant. Otherwise (claim-contributed keys)
      // all slots must have contributed AND the registration declares
      // role 3 AND every key is a registration participant; partial
      // claim-contributed sets are never persisted (they would corrupt
      // the wallet's role types and future 1854 update payloads).
      const participants = provenance?.participants?.map((p) => p.toLowerCase());
      const drepRecoveredFromRegistration =
        provenance?.recovered?.drep === true;
      const drepRestored =
        signersDRepKeys.length === signersAddressesToUse.length &&
        !!participants &&
        (provenance?.types ?? []).includes(3) &&
        (drepRecoveredFromRegistration
          ? signersDRepKeys.some((k) => k.trim().length > 0) &&
            signersDRepKeys.every(
              (k) =>
                k.trim().length === 0 ||
                participants.includes(k.trim().toLowerCase()),
            )
          : signersDRepKeys.every((k) => k.trim().length > 0) &&
            signersDRepKeys.every((k) =>
              participants.includes(k.trim().toLowerCase()),
            ));
      if (!drepRestored) {
        signersDRepKeysToUse = signersDRepKeys.map(() => "");
      }
    }

    createWallet({
      name: name,
      description: description,
      signersAddresses: signersAddressesToUse,
      signersDescriptions: signersDescriptions,
      signersStakeKeys: signersStakeKeysToUse,
      signersDRepKeys: signersDRepKeysToUse,
      numRequiredSigners: isLockedDraft
        ? numRequiredSigners || signersAddressesToUse.length
        : numRequiredSigners,
      scriptCbor: scriptCborToUse,
      rawImportBodies: inviteExtras.rawImportBodies ?? (importedPaymentCbor ? { paymentScriptMode: "stored" } : null),
      stakeCredentialHash: stakeCredentialHashToUse,
      type: nativeScriptType,
      ownerAddress: (walletInvite as { ownerAddress?: string } | null)?.ownerAddress,
    });
  }

  async function handleCreateNewWallet() {
    if (router.pathname == "/wallets/new-wallet-flow/save") {
      if (!userAddress) {
        toast({
          title: "Error",
          description: "Please connect your wallet before creating a wallet.",
          variant: "destructive",
        });
        return;
      }
      setLoading(true);
      createNewWallet({
        name: name,
        description: description,
        signersAddresses: signersAddresses,
        signersDescriptions: signersDescriptions,
        signersStakeKeys: signersStakeKeys,
        signersDRepKeys: signersDRepKeys,
        ownerAddress: userAddress,
        numRequiredSigners: numRequiredSigners,
        stakeCredentialHash: stakeKey || undefined,
        scriptType: nativeScriptType,
      });
    }
  }

  async function handleSaveWallet() {
    if (pathIsWalletInvite) {
      setLoading(true);
      updateNewWallet({
        walletId: walletInviteId || (Array.isArray(router.query.id) ? router.query.id[0] : router.query.id)!,
        name: name,
        description: description,
        signersAddresses: signersAddresses,
        signersDescriptions: signersDescriptions,
        signersStakeKeys: signersStakeKeys,
        signersDRepKeys: signersDRepKeys,
        numRequiredSigners: numRequiredSigners,
        stakeCredentialHash: stakeKey || undefined,
        scriptType: nativeScriptType,
      });
    }
  }

  // Save callbacks for create page
  const handleSaveWalletInfo = useCallback((newName: string, newDescription: string) => {
    if (walletInviteId || router.query.id) {
      saveToBackend({
        walletId: (walletInviteId || router.query.id) as string,
        name: newName,
        description: newDescription,
        signersAddresses: signersAddresses,
        signersDescriptions: signersDescriptions,
        signersStakeKeys: signersStakeKeys,
        signersDRepKeys: signersDRepKeys,
        numRequiredSigners: numRequiredSigners,
        stakeCredentialHash: stakeKey || undefined,
        scriptType: nativeScriptType,
      });
    }
  }, [walletInviteId, router.query.id, signersAddresses, 
      signersDescriptions, signersStakeKeys, signersDRepKeys, numRequiredSigners, saveToBackend, stakeKey, nativeScriptType]);

  const handleSaveSigners = useCallback((newAddresses: string[], newDescriptions: string[], newStakeKeys: string[], newDRepKeys: string[]) => {
    if (walletInviteId || router.query.id) {
      saveToBackend({
        walletId: (walletInviteId || router.query.id) as string,
        name: name,
        description: description,
        signersAddresses: newAddresses,
        signersDescriptions: newDescriptions,
        signersStakeKeys: newStakeKeys,
        signersDRepKeys: newDRepKeys,
        numRequiredSigners: numRequiredSigners,
        stakeCredentialHash: stakeKey || undefined,
        scriptType: nativeScriptType,
      });
    }
  }, [walletInviteId, router.query.id, name, description, numRequiredSigners, saveToBackend, stakeKey, nativeScriptType]);

  const handleSaveSignatureRules = useCallback((numRequired: number) => {
    // Save signature rules
    if (walletInviteId || router.query.id) {
      saveToBackend({
        walletId: (walletInviteId || router.query.id) as string,
        name: name,
        description: description,
        signersAddresses: signersAddresses,
        signersDescriptions: signersDescriptions,
        signersStakeKeys: signersStakeKeys,
        signersDRepKeys: signersDRepKeys,
        numRequiredSigners: numRequired,
        stakeCredentialHash: stakeKey || undefined,
        scriptType: nativeScriptType,
      });
    }
  }, [walletInviteId, router.query.id, name, description, signersAddresses, 
      signersDescriptions, signersStakeKeys, signersDRepKeys, saveToBackend, stakeKey, nativeScriptType]);

  const handleSaveAdvanced = useCallback((newStakeKey: string, scriptType: "all" | "any" | "atLeast") => {
    // Update local state
    setStakeKey(newStakeKey);
    setNativeScriptType(scriptType);
    
    // If external stake credential is set, clear all signer stake keys
    const updatedSignerStakeKeys = newStakeKey ? 
      signersStakeKeys.map(() => "") : 
      signersStakeKeys;
    
    // Update signer stake keys if external credential is set
    if (newStakeKey) {
      setSignerStakeKeys(updatedSignerStakeKeys);
    }
    
    if (walletInviteId || router.query.id) {
      saveToBackend({
        walletId: (walletInviteId || router.query.id) as string,
        name: name,
        description: description,
        signersAddresses: signersAddresses,
        signersDescriptions: signersDescriptions,
        signersStakeKeys: updatedSignerStakeKeys,
        signersDRepKeys: signersDRepKeys,
        numRequiredSigners: numRequiredSigners,
        stakeCredentialHash: newStakeKey || undefined,
        scriptType: scriptType,
      });
    }
  }, [walletInviteId, router.query.id, name, description, signersAddresses, 
      signersDescriptions, signersStakeKeys, signersDRepKeys, numRequiredSigners, saveToBackend, 
      setStakeKey, setNativeScriptType, setSignerStakeKeys]);

  // Remove external stake credential and try to backfill stake keys from addresses
  const removeExternalStakeAndBackfill = useCallback(() => {
    // Clear external stake credential
    setStakeKey("");

    // Attempt to resolve stake keys from existing addresses
    const backfilledStakeKeys = signersAddresses.map((addr, idx) => {
      try {
        // Try to derive stake reward address from payment address
        const rewardAddress = resolveRewardAddress(addr);
        return rewardAddress || signersStakeKeys[idx] || "";
      } catch {
        return signersStakeKeys[idx] || "";
      }
    });

    setSignerStakeKeys(backfilledStakeKeys);

    // Persist to backend if in an existing flow
    if (walletInviteId || router.query.id) {
      saveToBackend({
        walletId: (walletInviteId || router.query.id) as string,
        name,
        description,
        signersAddresses,
        signersDescriptions,
        signersStakeKeys: backfilledStakeKeys,
        signersDRepKeys,
        numRequiredSigners,
        stakeCredentialHash: null,
        scriptType: nativeScriptType,
      });
    }

    toast({
      title: "External stake removed",
      description: "Stake keys were backfilled from addresses where possible.",
      duration: 3000,
    });
  }, [signersAddresses, signersStakeKeys, signersDRepKeys, walletInviteId, router.query.id, name, description, signersDescriptions, numRequiredSigners, nativeScriptType, saveToBackend, toast]);

  // Fixed-signer drafts (e.g. CIP-0146 discovery invites): signer set and
  // script are fixed by an on-chain script, so editing is disabled.
  const lockedSigners = useMemo(() => {
    const raw = (walletInvite as { rawImportBodies?: RawImportBodies | null } | null)
      ?.rawImportBodies;
    return !!raw?.lockedSigners;
  }, [walletInvite]);

  // Validation
  const isValidForSave = !loading && !!name.trim();
  const hasSignerHashInAddresses = useMemo(() => {
    return signersAddresses.some((addr) => {
      if (!addr) return false;
      const isBech = addr.startsWith("addr1") || addr.startsWith("addr_test1");
      const isHex56 = /^[0-9a-fA-F]{56}$/.test(addr);
      return !isBech && isHex56;
    });
  }, [signersAddresses]);

  // Check if we have rawImportBodies with required data
  const hasValidRawImportBodies = useMemo(() => {
    if (!walletInvite) return false;
    const inviteExtras = (walletInvite as any) || {};
    return !!inviteExtras.rawImportBodies?.multisig?.payment_script;
  }, [walletInvite]);

  const isValidForCreate = signersAddresses.length > 0 &&
    !signersAddresses.some((signer) => !signer || signer.length === 0) &&
    (nativeScriptType !== "atLeast" || numRequiredSigners > 0) &&
    name.length > 0 &&
    !loading &&
    // Fixed-signer discovery drafts hard-block creation until every slot
    // is claimed — creating early would permanently hide the wallet from
    // unclaimed signers (addresses aren't editable after creation).
    (!hasSignerHashInAddresses || (allowCreateWithHashSigners && !lockedSigners)) &&
    // Allow creation if we have valid rawImportBodies, otherwise require multisigWallet
    (hasValidRawImportBodies || !!multisigWallet);

  return {
    // Core wallet data
    name,
    setName,
    description,
    setDescription,
    usesStored,
    setUsesStored,
    
    // Signers management
    signersAddresses,
    setSignerAddresses,
    signersDescriptions,
    setSignerDescriptions,
    signersStakeKeys,
    setSignerStakeKeys,
    signersDRepKeys,
    setSignerDRepKeys,
    signerIds,
    addSigner,
    removeSigner,

    // Signature rules
    numRequiredSigners,
    setNumRequiredSigners,
    nativeScriptType,
    setNativeScriptType,

    // Advanced options
    stakeKey,
    setStakeKey,
    removeExternalStakeAndBackfill,
    lockedSigners,
    
    // UI state
    loading,
    setLoading,
    
    // Computed values
    multisigWallet,
    isValidForSave,
    isValidForCreate,
    hasSignerHashInAddresses,
    hasValidRawImportBodies,
    
    // Bypass options
    allowCreateWithHashSigners,
    setAllowCreateWithHashSigners,
    
    // Router info
    router,
    pathIsWalletInvite,
    walletInviteId,
    
    // Dependencies
    user,
    userAddress,
    network,
    toast,
    
    // Data
    walletInvite,
    
    // Actions
    handleCreateNewWallet,
    handleSaveWallet,
    createNativeScript,
    
    // Mutations
    mutations: {
      deleteWalletInvite,
      createWallet,
      createNewWallet,
      updateNewWallet,
      saveToBackend,
    },
    
    // Save callbacks
    handleSaveWalletInfo,
    handleSaveSigners,
    handleSaveSignatureRules,
    handleSaveAdvanced,
  };
}
