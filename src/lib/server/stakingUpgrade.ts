import { TRPCError } from "@trpc/server";
import type { Wallet } from "@prisma/client";
import type { AuthCtx } from "@/server/api/trpc";
import {
  requiredApprovals,
  copyWalletMetadata,
} from "@/utils/walletAddressMode";
import { audit } from "@/lib/observability/audit";
import { normalizeStakeAddress } from "@/utils/addressCompatibility";
import {
  buildMultisigWallet,
  buildWallet,
  getWalletType,
} from "@/utils/common";
import { addressToNetwork, paymentKeyHash } from "@/utils/multisigSDK";
import type { DbWalletWithLegacy } from "@/types/wallet";
import { originalRoute } from "./originalFunds";

export function signerEdit(
  wallet: Wallet,
  keys: string[],
  sessionAddresses: string[],
) {
  const previous = wallet.signersStakeKeys.map(normalizeStakeAddress);
  const next = keys.map(normalizeStakeAddress);
  if (
    previous.length === next.length &&
    previous.every((key, i) => next[i] === key)
  )
    return {};

  const row = wallet as DbWalletWithLegacy;
  if (getWalletType(row) === "summon") return { signersStakeKeys: next };
  // The editor only fills the connected signer's empty slot. A stale form
  // must not erase another signer's contribution or replace a reviewed key.
  if (
    next.length > wallet.signersAddresses.length ||
    previous.some((key, i) => key && next[i] !== key) ||
    next.some(
      (key, i) =>
        key &&
        key !== previous[i] &&
        !sessionAddresses.includes(wallet.signersAddresses[i]!),
    )
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Stake keys changed. Refresh and add only your own missing stake key.",
    });
  const network = addressToNetwork(wallet.signersAddresses[0] ?? "");
  const before = buildWallet(row, network);
  const paymentOnly = !before.capabilities?.canStake;
  const rawImportBodies = copyWalletMetadata(row);
  rawImportBodies.paymentOnly = paymentOnly;
  delete rawImportBodies.stakingUpgrade;
  const after = buildWallet(
    { ...row, signersStakeKeys: next, rawImportBodies },
    network,
  );
  if (after.address !== before.address)
    throw new TRPCError({
      code: "CONFLICT",
      message: "Changing these stake keys would change the wallet address.",
    });
  // Votes only apply to the exact stake credentials each signer reviewed.
  return { signersStakeKeys: next, rawImportBodies };
}

type Upgrade = {
  walletId: string;
  activeAddress: string;
  source: string;
  destination: string;
  approve: boolean;
};

export function upgradeDecision(wallet: Wallet, input: Upgrade) {
  const row = wallet as DbWalletWithLegacy;
  if (!wallet.signersAddresses.includes(input.activeAddress))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a wallet signer can approve an address change.",
    });
  const network = addressToNetwork(input.activeAddress);
  const current = buildWallet(row, network);
  if (
    !current.capabilities?.stakingUpgradeAddress ||
    current.address !== input.source ||
    current.capabilities.stakingUpgradeAddress !== input.destination
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "The wallet changed. Refresh and review both addresses again.",
    });

  const signersStakeKeys = wallet.signersStakeKeys.map(normalizeStakeAddress);
  const rawImportBodies = copyWalletMetadata(row);
  const previous = rawImportBodies.stakingUpgrade;
  delete rawImportBodies.stakingUpgrade;
  delete rawImportBodies.paymentOnly;
  rawImportBodies.upgradedFromPayment = true;
  const candidate = {
    ...row,
    signersStakeKeys,
    rawImportBodies,
  } as DbWalletWithLegacy;
  const route = originalRoute(candidate, network, input.source);
  const scriptCbor = buildMultisigWallet(
    candidate,
    network,
  )?.getPaymentScript();
  if (
    !route ||
    route.source !== input.source ||
    route.destination !== input.destination ||
    !scriptCbor
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Unable to verify the staking address.",
    });

  const required = requiredApprovals(wallet);
  if (!required || required < 1 || required > wallet.signersAddresses.length)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Invalid signer threshold.",
    });
  const approvals =
    previous?.source === input.source &&
    previous.destination === input.destination
      ? previous.approvals
      : [];
  const votes = new Set(
    approvals.filter((a) => wallet.signersAddresses.includes(a)),
  );
  if (input.approve) votes.add(input.activeAddress);
  else votes.delete(input.activeAddress);
  // Two account addresses for one payment key cannot cast two votes.
  const count = new Set([...votes].map(paymentKeyHash)).size;
  const upgraded = input.approve && count >= required;
  if (!upgraded) {
    delete rawImportBodies.upgradedFromPayment;
    rawImportBodies.paymentOnly = true;
    if (votes.size)
      rawImportBodies.stakingUpgrade = {
        source: input.source,
        destination: input.destination,
        approvals: [...votes],
      };
  }
  return {
    upgraded,
    count,
    required,
    data: {
      rawImportBodies,
      ...(upgraded ? { scriptCbor, signersStakeKeys } : {}),
    },
  };
}

export async function approveStakingUpgrade(ctx: AuthCtx, input: Upgrade) {
  const result = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${input.walletId} FOR UPDATE`;
    const wallet = await tx.wallet.findUnique({
      where: { id: input.walletId },
    });
    if (!wallet) throw new TRPCError({ code: "NOT_FOUND" });
    const { data, ...decision } = upgradeDecision(wallet, input);
    if (
      decision.upgraded &&
      (await tx.transaction.findFirst({
        where: { walletId: wallet.id, state: 0 },
        select: { id: true },
      }))
    )
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Finish or cancel pending transactions before switching the receiving address.",
      });
    await tx.wallet.update({ where: { id: wallet.id }, data });
    return decision;
  });
  void audit(ctx.db, {
    actorAddress: input.activeAddress,
    actorType: "user",
    action: "wallet.staking_upgrade",
    resourceId: input.walletId,
    resourceType: "wallet",
    ip: ctx.ip,
    outcome: "success",
    metadata: {
      ...result,
      approve: input.approve,
      source: input.source,
      destination: input.destination,
    },
  });
  return result;
}
