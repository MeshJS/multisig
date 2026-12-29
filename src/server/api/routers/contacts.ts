import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { createTRPCRouter, protectedProcedure, type AuthCtx } from "../trpc";
import {
  activeAddress,
  activeAddressProcedure,
  assertSessionAddress,
} from "../activeUser";
import {
  contactChanges,
  contactFields,
  contactWrite,
  validateContactAddress,
} from "../contactFields";

// Older clients send only the wallet ID. New clients scope every operation
// and its cache key to the selected address within the multi-wallet session.
const contactProcedure = protectedProcedure.input(
  z.object({ activeAddress: activeAddress.optional() }),
);
const walletInput = z.object({ walletId: z.string().min(1) });

async function assertWalletAccess(
  ctx: AuthCtx,
  walletId: string,
  selected?: string,
) {
  if (selected) assertSessionAddress(ctx, selected);
  const wallet = await ctx.db.wallet.findUnique({
    where: { id: walletId },
    select: { signersAddresses: true, ownerAddress: true },
  });
  if (!wallet)
    throw new TRPCError({ code: "NOT_FOUND", message: "Wallet not found" });

  const addresses = selected
    ? [selected]
    : [ctx.sessionAddress, ...ctx.sessionWallets];
  const member = addresses.find(
    (address) =>
      address &&
      (wallet.signersAddresses.includes(address) ||
        wallet.ownerAddress === address),
  );
  if (!member) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Not authorized for this wallet",
    });
  }
  return member;
}

async function requireContact(ctx: AuthCtx, id: string, selected?: string) {
  const contact = await ctx.db.contact.findUnique({
    where: { id },
    select: { walletId: true, address: true },
  });
  if (!contact)
    throw new TRPCError({ code: "NOT_FOUND", message: "Contact not found" });
  const member = await assertWalletAccess(ctx, contact.walletId, selected);
  return { member, contact };
}

export const contactRouter = createTRPCRouter({
  // Owners can manage a book even when they are not listed as signers.
  listWallets: activeAddressProcedure.query(({ ctx, input }) =>
    ctx.db.wallet.findMany({
      where: {
        OR: [
          { ownerAddress: input.activeAddress },
          { signersAddresses: { has: input.activeAddress } },
        ],
      },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ),

  getAll: contactProcedure.input(walletInput).query(async ({ ctx, input }) => {
    await assertWalletAccess(ctx, input.walletId, input.activeAddress);
    return ctx.db.contact.findMany({
      where: { walletId: input.walletId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }),

  create: contactProcedure
    .input(walletInput.merge(contactFields))
    .mutation(async ({ ctx, input }) => {
      const { activeAddress, ...data } = input;
      const member = await assertWalletAccess(
        ctx,
        data.walletId,
        activeAddress,
      );
      await validateContactAddress(data.address, member);
      return contactWrite(ctx.db.contact.create({ data }));
    }),

  update: contactProcedure
    .input(contactChanges)
    .mutation(async ({ ctx, input }) => {
      const { activeAddress, id, ...data } = input;
      const { member, contact } = await requireContact(ctx, id, activeAddress);
      if (data.address !== undefined && data.address !== contact.address) {
        await validateContactAddress(data.address, member);
      }
      return contactWrite(
        ctx.db.contact.update({
          where: { id, walletId: contact.walletId },
          data,
        }),
      );
    }),

  delete: contactProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { contact } = await requireContact(
        ctx,
        input.id,
        input.activeAddress,
      );
      return contactWrite(
        ctx.db.contact.delete({
          where: { id: input.id, walletId: contact.walletId },
        }),
      );
    }),

  getByAddress: contactProcedure
    .input(walletInput.extend({ address: z.string() }))
    .query(async ({ ctx, input }) => {
      const { activeAddress, ...walletId_address } = input;
      await assertWalletAccess(ctx, input.walletId, activeAddress);
      return ctx.db.contact.findUnique({ where: { walletId_address } });
    }),
});
