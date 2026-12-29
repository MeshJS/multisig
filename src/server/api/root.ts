import { createCallerFactory, createTRPCRouter } from "@/server/api/trpc";
import { userRouter } from "./routers/users";
import { walletRouter } from "./routers/wallets";
import { transactionRouter } from "./routers/transactions";
import { signableRouter } from "./routers/signable";
import { ballotRouter } from "./routers/ballot";
import { proxyRouter } from "./routers/proxy";
import { migrationRouter } from "./routers/migrations";
import { authRouter } from "./routers/auth";
import { contactRouter } from "./routers/contacts";
import { personalContactRouter } from "./routers/personalContacts";
import { profileRouter } from "./routers/profiles";
import { botRouter } from "./routers/bot";
import { governanceRouter } from "./routers/governance";
import { documentRouter } from "./routers/documents";
import { notificationRouter } from "./routers/notifications";
import { mcpRouter } from "./routers/mcp";
import { taskRouter } from "./routers/tasks";

/**
 * This is the primary router for your server.
 *
 * All routers added in /api/routers should be manually added here.
 */
export const appRouter = createTRPCRouter({
  transaction: transactionRouter,
  user: userRouter,
  wallet: walletRouter,
  signable: signableRouter,
  ballot: ballotRouter,
  proxy: proxyRouter,
  mcp: mcpRouter,
  migration: migrationRouter,
  auth: authRouter,
  contact: contactRouter,
  personalContact: personalContactRouter,
  profile: profileRouter,
  bot: botRouter,
  governance: governanceRouter,
  notification: notificationRouter,
  document: documentRouter,
  task: taskRouter,
});

// export type definition of API
export type AppRouter = typeof appRouter;

/**
 * Create a server-side caller for the tRPC API.
 * @example
 * const trpc = createCaller(createContext);
 * const res = await trpc.post.all();
 *       ^? Post[]
 */
export const createCaller = createCallerFactory(appRouter);
