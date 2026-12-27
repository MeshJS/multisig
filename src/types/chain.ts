/**
 * Transaction details normalized by the Koios adapter. The narrow
 * `UTXO` in `@/types/transaction` (used by the zustand tx store) drops
 * fields the token-flow adapters need — notably the `collateral`/`reference`
 * flags on inputs, which must be excluded from value flows or balance math
 * breaks on script transactions. Existing consumers keep the narrow type.
 */
import type { UTXO } from "@/types/transaction";

export type ChainTxInput = UTXO & {
  tx_hash: string;
  collateral: boolean;
  reference: boolean;
  data_hash: string | null;
  inline_datum?: string | null;
};

export type ChainTxOutput = UTXO & {
  data_hash: string | null;
  inline_datum?: string | null;
  /** Collateral return output; only consumed when the script fails. */
  collateral?: boolean;
};

export type ChainTxUtxos = {
  hash: string;
  inputs: ChainTxInput[];
  outputs: ChainTxOutput[];
};

export type ChainTxInfo = {
  hash: string;
  block_height: number;
  block_time: number;
  fees: string; // lovelace
  deposit: string; // net deposit in lovelace; negative = refund
  valid_contract: boolean;
  withdrawal_count: number;
  delegation_count: number;
  stake_cert_count: number;
  pool_update_count: number;
  pool_retire_count: number;
  asset_mint_or_burn_count: number;
  redeemer_count: number;
};

export type ChainTxWithdrawal = {
  address: string; // stake address
  amount: string; // lovelace
};

export type ChainTxDelegation = {
  index: number;
  cert_index: number;
  address: string; // stake address
  pool_id: string;
};

export type ChainTxStakeCert = {
  cert_index: number;
  address: string; // stake address
  registration: boolean;
};

export type DrepUpdate = {
  tx_hash: string;
  cert_index: number;
  action: "registered" | "updated" | "deregistered";
};

/** Everything the token-flow visualization needs for one on-chain tx. */
export type TxFlowData = {
  info: ChainTxInfo;
  utxos: ChainTxUtxos;
  withdrawals?: ChainTxWithdrawal[];
  delegations?: ChainTxDelegation[];
  stakes?: ChainTxStakeCert[];
  poolUpdates?: unknown[];
};
