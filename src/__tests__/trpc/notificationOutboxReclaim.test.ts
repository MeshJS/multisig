import { randomUUID } from "crypto";
import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/notifications/channels/email/resend", () => ({
  sendEmailViaResend: jest.fn(async () => ({
    provider: "resend",
    messageId: "msg_reclaim",
  })),
}));

const HAVE_DB = !!process.env.DATABASE_URL;
const describeWithDb = HAVE_DB ? describe : describe.skip;

let db: typeof import("@/server/db").db;
let drainNotificationOutbox: typeof import("@/lib/notifications/worker").drainNotificationOutbox;
let STALE_SENDING_MS: number;
let sendMock: jest.Mock;
const createdIds: string[] = [];

// Runs against real Postgres because the guarantee under test is the
// database's: two drains racing for the same abandoned row must not both
// send it, which the mocked unit tests can only assert by call shape.
describeWithDb("notification outbox: abandoned 'sending' rows", () => {
  beforeAll(async () => {
    ({ db } = await import("@/server/db"));
    ({ drainNotificationOutbox, STALE_SENDING_MS } = await import(
      "@/lib/notifications/worker"
    ));
    const resend = await import("@/lib/notifications/channels/email/resend");
    sendMock = resend.sendEmailViaResend as unknown as jest.Mock;
  });

  afterEach(async () => {
    sendMock.mockReset();
    sendMock.mockImplementation(async () => ({
      provider: "resend",
      messageId: "msg_reclaim",
    }));
    if (createdIds.length > 0) {
      await db.notificationDelivery.deleteMany({
        where: { id: { in: createdIds.splice(0) } },
      });
    }
  });

  // email.verify is not preference-gated, so no settings row is needed.
  async function seedSendingRow(stuckForMs: number, attempts = 1) {
    const suffix = randomUUID();
    const row = await db.notificationDelivery.create({
      data: {
        eventType: "email.verify",
        channel: "email",
        recipientAddress: `addr_test_${suffix}`,
        recipientEmail: `${suffix}@example.com`,
        resourceType: "wallet",
        resourceId: `wallet_${suffix}`,
        idempotencyKey: `reclaim-test/${suffix}`,
        subject: "Verify your email",
        payload: { html: "<p>verify</p>", text: "verify" },
        status: "sending",
        attempts,
      },
    });
    createdIds.push(row.id);
    // @updatedAt would overwrite a value passed through the client.
    await db.$executeRaw`UPDATE "NotificationDelivery" SET "updatedAt" = ${new Date(
      Date.now() - stuckForMs,
    )} WHERE id = ${row.id}`;
    return row.id;
  }

  it("re-sends a row abandoned mid-send exactly once when two drains race for it", async () => {
    const id = await seedSendingRow(STALE_SENDING_MS + 60_000);
    // Force the worst interleaving: both drains read the row before either
    // claims it (a barrier after findMany), and the first send is held open so
    // the second claim lands while the row is still "sending". Without the
    // barrier the first claim bumps updatedAt before the second read, the row
    // no longer looks stale, and the race is never exercised.
    const delegate = db.notificationDelivery;
    let reads = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>((resolve) => (releaseReads = resolve));
    const racingDb = {
      notificationDelivery: {
        findMany: async (args: Parameters<typeof delegate.findMany>[0]) => {
          const rows = await delegate.findMany(args);
          if (++reads === 2) releaseReads();
          await bothRead;
          return rows;
        },
        updateMany: (args: Parameters<typeof delegate.updateMany>[0]) =>
          delegate.updateMany(args),
        update: (args: Parameters<typeof delegate.update>[0]) =>
          delegate.update(args),
      },
      walletSignerNotificationSetting: db.walletSignerNotificationSetting,
    } as unknown as typeof db;
    sendMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { provider: "resend", messageId: "msg_reclaim" };
    });

    await Promise.all([
      drainNotificationOutbox(racingDb, { limit: 100 }),
      drainNotificationOutbox(racingDb, { limit: 100 }),
    ]);

    const sentToThisRow = sendMock.mock.calls.filter(
      (call) =>
        (call[0] as { idempotencyKey?: string }).idempotencyKey ===
        `notification-delivery/${id}`,
    );
    expect(sentToThisRow).toHaveLength(1);
    const row = await db.notificationDelivery.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("sent");
    expect(row.attempts).toBe(2);
    expect(row.providerMessageId).toBe("msg_reclaim");
  });

  it("leaves a row that is still inside the stale window alone", async () => {
    const id = await seedSendingRow(60_000);

    await drainNotificationOutbox(db, { limit: 100 });

    const row = await db.notificationDelivery.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("sending");
    expect(row.attempts).toBe(1);
  });

  it("fails an abandoned row that had no attempts left", async () => {
    const id = await seedSendingRow(STALE_SENDING_MS + 60_000, 5);

    await drainNotificationOutbox(db, { limit: 100 });

    const row = await db.notificationDelivery.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(5);
    expect(row.lastError).toMatch(/did not complete/);
  });
});
