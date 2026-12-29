import { BIO_LIMIT, DISPLAY_NAME_LIMIT, isAvatarCid } from "@/lib/profile";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { activeAddressProcedure, activeUserProcedure } from "../activeUser";
import { createTRPCRouter } from "../trpc";

const sharedFields = { displayName: true, bio: true, avatarCid: true } as const;
const ownFields = { ...sharedFields, visibility: true } as const;
const profileChanges = z.object({
  displayName: z
    .string()
    .trim()
    .max(DISPLAY_NAME_LIMIT)
    .transform((s) => s || null)
    .nullish(),
  bio: z
    .string()
    .trim()
    .max(BIO_LIMIT)
    .transform((s) => s || null)
    .nullish(),
  avatarCid: z
    .string()
    .trim()
    .max(64)
    .refine(isAvatarCid, "Invalid image CID")
    .nullish(),
  visibility: z.enum(["PRIVATE", "ACCEPTED_WALLETS"]).optional(),
});

export const profileRouter = createTRPCRouter({
  getMine: activeUserProcedure.query(async ({ ctx }) => {
    const profile = await ctx.db.userProfile.findUnique({
      where: { userId: ctx.userId },
      select: ownFields,
    });
    return (
      profile ?? {
        displayName: null,
        bio: null,
        avatarCid: null,
        visibility: "PRIVATE" as const,
      }
    );
  }),

  saveMine: activeUserProcedure
    .input(profileChanges)
    .mutation(({ ctx, input }) => {
      const { displayName, bio, avatarCid, visibility } = input;
      const fields = { displayName, bio, avatarCid, visibility };
      return ctx.db.userProfile.upsert({
        where: { userId: ctx.userId },
        create: { userId: ctx.userId, ...fields },
        update: fields,
        select: ownFields,
      });
    }),

  forWallet: activeAddressProcedure
    .input(z.object({ walletId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const wallet = await ctx.db.wallet.findUnique({
        where: { id: input.walletId },
        select: { ownerAddress: true, signersAddresses: true, verified: true },
      });
      if (
        !wallet ||
        (wallet.ownerAddress !== input.activeAddress &&
          !wallet.signersAddresses.includes(input.activeAddress))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized for this wallet",
        });
      }

      // A wallet creator can name anyone. Only the signer can accept this wallet.
      const accepted = new Set(wallet.verified);
      const addresses = wallet.signersAddresses.filter((address) =>
        accepted.has(address),
      );
      const profiles = addresses.length
        ? await ctx.db.userProfile.findMany({
            where: {
              visibility: "ACCEPTED_WALLETS",
              user: { address: { in: addresses } },
            },
            select: { ...sharedFields, user: { select: { address: true } } },
          })
        : [];
      return Object.fromEntries(
        profiles.map(({ user, ...profile }) => [user.address, profile]),
      );
    }),
});
