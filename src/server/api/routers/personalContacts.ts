import { z } from "zod";

import { activeUserProcedure } from "../activeUser";
import {
  contactChanges,
  contactFields,
  contactWrite,
  validateContactAddress,
} from "../contactFields";
import { createTRPCRouter } from "../trpc";

const fields = {
  id: true,
  name: true,
  address: true,
  description: true,
} as const;

export const personalContactRouter = createTRPCRouter({
  list: activeUserProcedure.query(({ ctx }) =>
    ctx.db.personalContact.findMany({
      where: { userId: ctx.userId },
      select: fields,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ),

  create: activeUserProcedure
    .input(contactFields)
    .mutation(async ({ ctx, input }) => {
      const { activeAddress, ...data } = input;
      await validateContactAddress(data.address, activeAddress);
      return contactWrite(
        ctx.db.personalContact.create({
          data: { ...data, userId: ctx.userId },
          select: fields,
        }),
      );
    }),

  update: activeUserProcedure
    .input(contactChanges)
    .mutation(async ({ ctx, input }) => {
      const { activeAddress, id, ...data } = input;
      if (data.address !== undefined)
        await validateContactAddress(data.address, activeAddress);
      return contactWrite(
        ctx.db.personalContact.update({
          where: { id, userId: ctx.userId },
          data,
          select: fields,
        }),
      );
    }),

  delete: activeUserProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) =>
      contactWrite(
        ctx.db.personalContact.delete({
          where: { id: input.id, userId: ctx.userId },
          select: { id: true },
        }),
      ),
    ),
});
