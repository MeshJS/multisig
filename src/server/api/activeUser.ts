import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { protectedProcedure, type AuthCtx } from "./trpc";

export const activeAddress = z.string().min(1).max(512);

export function assertSessionAddress(ctx: AuthCtx, address: string) {
  if (address !== ctx.sessionAddress && !ctx.sessionWallets.includes(address)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Address mismatch" });
  }
}

// The selected account can differ from the most recently authorised one.
// Include it in the query input so switching accounts also changes the cache key.
export const activeAddressProcedure = protectedProcedure
  .input(z.object({ activeAddress }))
  .use(({ ctx, input, next }) => {
    assertSessionAddress(ctx, input.activeAddress);
    return next();
  });

export const activeUserProcedure = activeAddressProcedure.use(
  async ({ ctx, input, next }) => {
    const user = await ctx.db.user.findUnique({
      where: { address: input.activeAddress },
      select: { id: true },
    });
    if (!user) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Account not found" });
    }
    return next({ ctx: { userId: user.id } });
  },
);
