import type { MeshTxBuilder, UTxO } from "@meshsdk/core";
import type { Wallet } from "@/types/wallet";
import { isValidDrepId } from "@/lib/tx-draft/drep";
import { AUTO_ABSTAIN_DREP, NO_CONFIDENCE_DREP } from "@/lib/staking/vote-choices";

/** Draft value for the protocol Always-No-Confidence DRep. */
export { NO_CONFIDENCE_DREP };

/** Auto-Abstain, No-Confidence, or a drep1... id. */
export type StakingDRepChoice = string;

export function isValidStakingDRep(choice: string): boolean {
  return choice === NO_CONFIDENCE_DREP || isValidDrepId(choice);
}

function toMeshDRep(choice: StakingDRepChoice) {
  if (choice === AUTO_ABSTAIN_DREP) return { alwaysAbstain: null };
  if (choice === NO_CONFIDENCE_DREP) return { alwaysNoConfidence: null };
  return { dRepId: choice };
}

/** Delegate voting power independently of stake-pool delegation. */
export function buildWalletVoteDelegation(
  builder: MeshTxBuilder,
  wallet: Wallet,
  inputs: UTxO[],
  dRepId: string,
  registered: boolean,
) {
  const reward = wallet.capabilities?.stakeAddress;
  const stakeScript = wallet.stakeScriptCbor;
  if (!reward || !stakeScript || !wallet.scriptCbor)
    throw new Error("This wallet needs a staking credential to delegate.");
  if (
    dRepId !== AUTO_ABSTAIN_DREP &&
    dRepId !== NO_CONFIDENCE_DREP &&
    (!dRepId.startsWith("drep1") || !isValidDrepId(dRepId))
  )
    throw new Error("Select a valid DRep.");
  if (!inputs.length || inputs.some(({ output }) => output.address !== wallet.address))
    throw new Error("Select inputs from this multisig wallet.");
  for (const { input, output } of inputs) {
    builder.txIn(input.txHash, input.outputIndex, output.amount, output.address)
      .txInScript(wallet.scriptCbor);
  }
  if (!registered) builder.registerStakeCertificate(reward).certificateScript(stakeScript);
  builder.voteDelegationCertificate(toMeshDRep(dRepId), reward).certificateScript(stakeScript);
  builder.changeAddress(wallet.address);
}

export type StakingActionApi =
  | "register"
  | "deregister"
  | "delegate"
  | "register_and_delegate";

export type StakingActionUi =
  | "register"
  | "deregister"
  | "delegate"
  | "withdrawal"
  | "registerAndDelegate";

type StakingActionConfig = {
  execute: () => void;
  description: string;
};

/**
 * Mirrors StakingActions/stake.tsx certificate wiring (minus withdrawal, which needs reward balance).
 */
export function buildStakingCertificateActions({
  txBuilder,
  rewardAddress,
  stakingScript,
  poolHex,
  dRep,
  dRepAlreadyDelegated,
}: {
  txBuilder: MeshTxBuilder;
  rewardAddress: string;
  stakingScript: string;
  poolHex: string;
  /** The stake credential already has an on-chain vote delegation, so none is added. */
  dRepAlreadyDelegated?: boolean;
  /** Required for delegate / register_and_delegate: stake never goes to a pool without a DRep. */
  dRep?: StakingDRepChoice;
}): Record<StakingActionApi, StakingActionConfig> {
  const delegateWithDRep = () => {
    if (dRepAlreadyDelegated) {
      txBuilder
        .delegateStakeCertificate(rewardAddress, poolHex)
        .certificateScript(stakingScript);
      return;
    }
    if (!dRep || !isValidStakingDRep(dRep)) {
      throw new Error(
        "Staking requires a DRep: choose Auto-Abstain, No-Confidence, or a drep1... id.",
      );
    }
    txBuilder
      .delegateStakeCertificate(rewardAddress, poolHex)
      .certificateScript(stakingScript);
    txBuilder
      .voteDelegationCertificate(toMeshDRep(dRep), rewardAddress)
      .certificateScript(stakingScript);
  };
  return {
    register: {
      execute: () =>
        txBuilder
          .registerStakeCertificate(rewardAddress)
          .certificateScript(stakingScript),
      description: "Register stake.",
    },
    deregister: {
      execute: () =>
        txBuilder
          .deregisterStakeCertificate(rewardAddress)
          .certificateScript(stakingScript),
      description: "Deregister stake.",
    },
    delegate: {
      execute: delegateWithDRep,
      description: "Delegate stake and vote.",
    },
    register_and_delegate: {
      execute: () => {
        txBuilder
          .registerStakeCertificate(rewardAddress)
          .certificateScript(stakingScript);
        delegateWithDRep();
      },
      description: "Register & delegate stake and vote.",
    },
  };
}

/** UI + withdrawal — same as stake.tsx StakingActionConfig map. */
export function buildStakingActionConfigs({
  txBuilder,
  rewardAddress,
  stakingScript,
  poolHex,
  rewards,
  dRep,
  dRepAlreadyDelegated,
}: {
  txBuilder: MeshTxBuilder;
  rewardAddress: string;
  stakingScript: string;
  poolHex: string;
  rewards: string;
  dRep?: StakingDRepChoice;
  dRepAlreadyDelegated?: boolean;
}): Record<StakingActionUi, StakingActionConfig & { successTitle: string; successMessage: string }> {
  const base = buildStakingCertificateActions({
    txBuilder,
    rewardAddress,
    stakingScript,
    poolHex,
    dRep,
    dRepAlreadyDelegated,
  });
  return {
    register: {
      ...base.register,
      successTitle: "Stake Registered",
      successMessage: "Your stake address has been registered.",
    },
    deregister: {
      ...base.deregister,
      successTitle: "Stake Deregistered",
      successMessage: "Your stake address has been deregistered.",
    },
    delegate: {
      ...base.delegate,
      successTitle: "Stake Delegated",
      successMessage: "Your stake has been delegated.",
    },
    withdrawal: {
      execute: () => {
        if (!/^\d+$/.test(rewards) || BigInt(rewards) === 0n) {
          throw new Error("No rewards are available to withdraw.");
        }
        txBuilder.withdrawal(rewardAddress, rewards).withdrawalScript(stakingScript);
      },
      description: "Withdraw rewards.",
      successTitle: "Reward withdrawal created",
      successMessage: "Check Transactions for signatures and confirmation.",
    },
    registerAndDelegate: {
      ...base.register_and_delegate,
      successTitle: "Stake Registered & Delegated",
      successMessage: "Your stake address has been registered and delegated.",
    },
  };
}
