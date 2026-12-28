import { type NativeScript } from "@meshsdk/core";
import { type Wallet as DbWallet } from "@prisma/client";

export interface RawImportBodiesUser {
  ada_handle?: string;
  address_bech32?: string;
  id?: string;
  name?: string;
  profile_photo_url?: string;
  stake_pubkey_hash_hex?: string;
  [key: string]: unknown;
}

export interface RawImportBodiesCommunity {
  description?: string;
  id?: string;
  name?: string;
  profile_photo_url?: string;
  verified?: boolean;
  verified_name?: string;
  [key: string]: unknown;
}

export interface RawImportBodiesMultisig {
  address?: string;
  created_at?: string;
  id?: string;
  name?: string;
  payment_script?: string;
  stake_script?: string;
  [key: string]: unknown;
}

export interface RawImportBodies {
  /** Absent on historical wallets, whose receive screen used signer order when unstaked. */
  paymentScriptMode?: "sorted" | "stored";
  upgradedFromPayment?: boolean;
  paymentOnly?: boolean;
  stakingUpgrade?: { source: string; destination: string; approvals: string[] };
  community?: RawImportBodiesCommunity;
  multisig?: RawImportBodiesMultisig;
  timestamp?: string;
  users?: RawImportBodiesUser[];
  provenance?: WalletImportProvenance;
  // When true, the import-wallet flow filled this row and the signer set must
  // not be edited on this instance — the canonical signer list lives on the
  // origin. Surface in any UI that adds/removes/edits signers.
  lockedSigners?: boolean;
  [key: string]: unknown;
}

export interface WalletCapabilities {
  canStake: boolean;
  /** Historical deposit address, only for checking and moving old funds. */
  originalAddress?: string;
  alternateAddresses?: string[];
  /** Only a preview until the wallet's signers approve this destination. */
  stakingUpgradeAddress?: string;
  canVote: boolean;
  address: string;
  stakeAddress?: string;
  dRepId?: string;
}

export type WalletImportProvenance =
  | {
      origin: "summon";
      validationToken: string;
      summonWalletId: string;
      importedAt: string;
    }
  | {
      origin: "instance";
      originUrl: string;
      originalWalletId: string;
      verifiedSigner: string;
      importedAt: string;
    }
  | {
      origin: "cbor";
      verifiedSigner: string;
      importedAt: string;
    }
  | {
      origin: "json";
      sourceInstance: string;
      originalWalletId: string;
      payloadHash: string;
      importedAt: string;
    }
  | {
      origin: "cip146-discovery";
      registrationTxHash: string;
      expectedAddress: string;
      network: number;
      importedAt: string;
      /** On-chain stake credential (script hash) of the wallet address */
      stakeCredentialHash?: string | null;
      /** Registration metadata `types` (roles present on-chain) */
      types?: number[];
      /** Lowercased registration participant key hashes (all roles) */
      participants?: string[];
    };

export type DbWalletWithLegacy = DbWallet & {
  rawImportBodies?: RawImportBodies | null;
};

export type Wallet = DbWalletWithLegacy & {
  nativeScript: NativeScript;
  address: string;
  dRepId: string;
  stakeScriptCbor?: string;
  capabilities?: WalletCapabilities;
};

