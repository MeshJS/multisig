import { type TRPCError } from "@trpc/server";

import type { AnnotatedTask } from "@/server/api/routers/tasks";

/**
 * The task shape the v1 `tasks` / `taskUpsert` handlers return (and so the
 * `task_list` / `task_upsert` MCP tools, which wrap them). Dates as ISO
 * strings, recipients in base units, and the derived payout state.
 */
export function serializeTask(task: AnnotatedTask) {
  return {
    id: task.id,
    walletId: task.walletId,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    assigneeAddress: task.assigneeAddress,
    dueDate: task.dueDate ? task.dueDate.toISOString() : null,
    position: task.position,
    createdBy: task.createdBy,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    recipients: task.recipients.map((r) => ({
      address: r.address,
      unit: r.unit,
      /** Base units: lovelace, or the token's raw quantity. */
      quantity: r.quantity,
      label: r.label,
    })),
    payout: task.payout,
  };
}

export type SerializedTask = ReturnType<typeof serializeTask>;

/**
 * A tRPC error from an in-process router (`task`, `document`, `wallet`) →
 * the `{status, body}` a v1 handler answers with. The router owns
 * authorization and validation, so its codes are the contract; this only maps
 * them onto HTTP.
 *
 * WHY 5xx bodies are generic: `createCaller` wraps EVERY failure as a
 * TRPCError, so a Prisma fault arrives here as INTERNAL_SERVER_ERROR carrying
 * the driver's own message ("Can't reach database server at <host>:5432",
 * the failing query). Relaying it leaked infrastructure detail to any
 * token holder and, through the MCP tools that wrap these handlers, into a
 * model's context. Only the codes routers throw on purpose keep their message.
 *
 * WHY 429: every tRPC procedure runs the per-IP rate limiter in
 * `server/api/trpc.ts`, which throws TOO_MANY_REQUESTS. Answering that with
 * 500 told a bot "server fault" instead of "slow down". Handlers answer it
 * with `sendTrpcRateLimited` first, which adds Retry-After; the mapping here
 * is the fallback.
 *
 * Callers should log a 5xx and answer it from their own catch-all rather than
 * send this body: the generic body is a safety net, not a log.
 */
export function trpcErrorToHttp(error: TRPCError): {
  status: number;
  body: { error: string; code: string };
} {
  const status = CLIENT_STATUS[error.code];
  if (status === undefined) {
    return {
      status: 500,
      body: { error: "Internal Server Error", code: "INTERNAL_SERVER_ERROR" },
    };
  }
  return { status, body: { error: readableMessage(error), code: error.code } };
}

/** tRPC codes the routers throw deliberately, and their HTTP status. */
const CLIENT_STATUS: Partial<Record<TRPCError["code"], number>> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PRECONDITION_FAILED: 412,
  PAYLOAD_TOO_LARGE: 413,
  TOO_MANY_REQUESTS: 429,
};

/**
 * A zod input failure reaches the caller as the ZodError message, which is
 * the JSON-serialized issue list. Surface the first issue as a sentence a
 * caller (or a model) can act on instead.
 */
function readableMessage(error: TRPCError): string {
  if (error.code !== "BAD_REQUEST") return error.message;
  try {
    const issues = JSON.parse(error.message) as unknown;
    const first = Array.isArray(issues) ? (issues[0] as { path?: unknown; message?: unknown }) : null;
    if (first && typeof first.message === "string") {
      const path = Array.isArray(first.path) && first.path.length > 0 ? `${first.path.join(".")}: ` : "";
      return `${path}${first.message}`;
    }
  } catch {
    /* not a zod message */
  }
  return error.message;
}
