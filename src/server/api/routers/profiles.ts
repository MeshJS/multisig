import { base32nopad, base58 } from "@scure/base";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { activeAddressProcedure, activeUserProcedure } from "../activeUser";
import { createTRPCRouter } from "../trpc";

// Pinata image uploads use SHA-256 with DAG-PB (CIDv0/v1) or raw (CIDv1).
// Accept only a canonical content ID, never a URL, path or arbitrary codec.
function isAvatarCid(cid: string): boolean {
  try {
    if (/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) {
      const bytes = base58.decode(cid);
      return bytes.length === 34 && bytes[0] === 0x12 && bytes[1] === 32;
    }
    if (!/^b[a-z2-7]{58}$/.test(cid)) return false;
    const bytes = base32nopad.decode(cid.slice(1).toUpperCase());
    return (
      bytes.length === 36 &&
      bytes[0] === 1 &&
      (bytes[1] === 0x70 || bytes[1] === 0x55) &&
      bytes[2] === 0x12 &&
      bytes[3] === 32
    );
  } catch {
    return false;
  }
}

const sharedFields = { displayName: true, bio: true, avatarCid: true } as const;
const ownFields = { ...sharedFields, visibility: true } as const;
const profileChanges = z.object({
  displayName: z
    .string()
    .trim()
    .max(128)
    .transform((s) => s || null)
    .nullish(),
  bio: z
    .string()
    .trim()
    .max(160)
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
