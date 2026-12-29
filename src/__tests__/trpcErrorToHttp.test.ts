import { describe, expect, it } from "@jest/globals";
import { initTRPC, TRPCError } from "@trpc/server";

import { trpcErrorToHttp } from "@/lib/task-payout/serialize";

/**
 * `trpcErrorToHttp` turns an in-process router's TRPCError into the HTTP
 * answer of the v1 `tasks`, `taskUpsert`, `documents` and `documentDetail`
 * handlers (and so of the MCP tools that wrap them).
 *
 * Contract: codes a router throws on purpose keep their status and message;
 * anything else — above all a database failure, which `createCaller` wraps
 * as INTERNAL_SERVER_ERROR with the driver's own text — is a generic 500.
 */

const DRIVER_TEXT =
  "Can't reach database server at `db.internal.railway:5432`";

/** The error a router call really produces when Prisma throws inside it. */
async function wrappedDatabaseFailure(): Promise<TRPCError> {
  const t = initTRPC.create();
  const router = t.router({
    list: t.procedure.query(() => {
      throw new Error(DRIVER_TEXT);
    }),
  });
  try {
    await t.createCallerFactory(router)({}).list();
  } catch (error) {
    return error as TRPCError;
  }
  throw new Error("expected the procedure to throw");
}

describe("trpcErrorToHttp", () => {
  it.each([
    ["BAD_REQUEST", 400],
    ["UNAUTHORIZED", 401],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
    ["CONFLICT", 409],
    ["PRECONDITION_FAILED", 412],
    ["PAYLOAD_TOO_LARGE", 413],
    ["TOO_MANY_REQUESTS", 429],
  ] as const)("answers a deliberate %s with %i and its message", (code, status) => {
    const mapped = trpcErrorToHttp(new TRPCError({ code, message: "said on purpose" }));
    expect(mapped).toEqual({ status, body: { error: "said on purpose", code } });
  });

  it("never relays a wrapped database failure's message", async () => {
    const error = await wrappedDatabaseFailure();
    // Guard the premise: createCaller really does keep the driver text.
    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe("INTERNAL_SERVER_ERROR");
    expect(error.message).toBe(DRIVER_TEXT);

    const mapped = trpcErrorToHttp(error);
    expect(mapped).toEqual({
      status: 500,
      body: { error: "Internal Server Error", code: "INTERNAL_SERVER_ERROR" },
    });
  });

  it("treats any other server-side code as a generic 500", () => {
    const mapped = trpcErrorToHttp(
      new TRPCError({ code: "TIMEOUT", message: "upstream at 10.0.0.4 timed out" }),
    );
    expect(mapped.status).toBe(500);
    expect(JSON.stringify(mapped.body)).not.toContain("10.0.0.4");
  });

  it("still flattens a zod failure to its first issue", () => {
    const issues = JSON.stringify([{ path: ["title"], message: "Required" }]);
    const mapped = trpcErrorToHttp(new TRPCError({ code: "BAD_REQUEST", message: issues }));
    expect(mapped.body.error).toBe("title: Required");
  });
});
