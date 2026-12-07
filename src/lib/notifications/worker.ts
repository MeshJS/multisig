import type {
  PrismaClient,
  WalletSignerNotificationSetting,
} from "@prisma/client";

import {
  getNotificationPreferenceField,
  NOTIFICATION_STATUS_FAILED,
  NOTIFICATION_STATUS_PENDING,
  NOTIFICATION_STATUS_RETRYING,
  NOTIFICATION_STATUS_SENDING,
  NOTIFICATION_STATUS_SENT,
  type NotificationPreferenceField,
} from "./events";
import { getSkipReason } from "./recipients";
import { sendEmailViaResend } from "./channels/email/resend";

const RETRY_DELAYS_MS = [
  5 * 60 * 1000,
  30 * 60 * 1000,
  2 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];
const MAX_ATTEMPTS = 5;

// A row is claimed (status "sending") before the provider call and settled
// after it. If the function dies in between (Vercel maxDuration is 60s, and a
// drain of 100 rows sends them one after another) the row used to stay
// "sending" for ever: the queue only picks pending/retrying, so the email was
// silently lost. Rows left "sending" this long are treated as abandoned and
// retried. The window is far past any function lifetime, so a send that is
// still in flight is never taken over.
export const STALE_SENDING_MS = 10 * 60 * 1000;

// Stop claiming new rows once a drain has run this long, so it finishes inside
// the 60s function limit instead of being killed mid-send. Unclaimed rows stay
// queued for the next run.
export const DRAIN_TIME_BUDGET_MS = 40 * 1000;

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function getNextAttemptAt(attempts: number): Date {
  const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
  return new Date(Date.now() + delay);
}

function getPayloadString(
  payload: unknown,
  key: "html" | "text",
): string | null {
  if (!payload || typeof payload !== "object") return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value : null;
}

// Preference-gated deliveries re-check the signer's current settings at send
// time so a toggle flipped after enqueue is still honored. Returns null for
// exempt events (email.verify must be able to reach an address that is not
// yet opted in or verified) and for rows without a wallet scope.
function preferenceFieldFor(delivery: {
  eventType: string;
  walletId: string | null;
  resourceType: string;
}): NotificationPreferenceField | null {
  if (!delivery.walletId) return null;
  return getNotificationPreferenceField(
    delivery.eventType,
    delivery.resourceType,
  );
}

// Stable across every attempt of one delivery, so the provider can tell a
// resend of an email it already accepted from a new one.
function providerIdempotencyKey(deliveryId: string): string {
  return `notification-delivery/${deliveryId}`;
}

export async function drainNotificationOutbox(
  db: PrismaClient,
  options: { limit?: number; timeBudgetMs?: number } = {},
) {
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
  const timeBudgetMs = options.timeBudgetMs ?? DRAIN_TIME_BUDGET_MS;
  const startedAt = Date.now();
  const now = new Date(startedAt);
  const deliveries = await db.notificationDelivery.findMany({
    where: {
      recipientEmail: { not: null },
      OR: [
        {
          status: {
            in: [NOTIFICATION_STATUS_PENDING, NOTIFICATION_STATUS_RETRYING],
          },
          nextAttemptAt: { lte: now },
        },
        {
          status: NOTIFICATION_STATUS_SENDING,
          updatedAt: { lte: new Date(startedAt - STALE_SENDING_MS) },
        },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  const gatedDeliveries = deliveries.filter(
    (delivery) => preferenceFieldFor(delivery) !== null,
  );
  const settingsByKey = new Map<string, WalletSignerNotificationSetting>();
  if (gatedDeliveries.length > 0) {
    const settings = await db.walletSignerNotificationSetting.findMany({
      where: {
        OR: gatedDeliveries.map((delivery) => ({
          walletId: delivery.walletId!,
          signerAddress: delivery.recipientAddress,
        })),
      },
    });
    for (const setting of settings) {
      settingsByKey.set(`${setting.walletId}:${setting.signerAddress}`, setting);
    }
  }

  const results = [];

  for (const delivery of deliveries) {
    if (Date.now() - startedAt >= timeBudgetMs) break;

    const preferenceField = preferenceFieldFor(delivery);
    if (preferenceField) {
      const setting = settingsByKey.get(
        `${delivery.walletId}:${delivery.recipientAddress}`,
      );
      const skipReason = getSkipReason(setting, preferenceField);
      if (skipReason) {
        const marked = await db.notificationDelivery.updateMany({
          where: {
            id: delivery.id,
            status: delivery.status,
            updatedAt: delivery.updatedAt,
          },
          data: {
            status: skipReason,
            lastError: null,
          },
        });
        if (marked.count > 0) {
          results.push({ ...delivery, status: skipReason, lastError: null });
        }
        continue;
      }
    }

    // An abandoned send already counted its attempt. Once that was the last
    // one, give up instead of sending a sixth time.
    if (
      delivery.status === NOTIFICATION_STATUS_SENDING &&
      delivery.attempts >= MAX_ATTEMPTS
    ) {
      const lastError = "Send did not complete before the worker stopped";
      const marked = await db.notificationDelivery.updateMany({
        where: {
          id: delivery.id,
          status: delivery.status,
          updatedAt: delivery.updatedAt,
        },
        data: { status: NOTIFICATION_STATUS_FAILED, lastError },
      });
      if (marked.count > 0) {
        results.push({
          ...delivery,
          status: NOTIFICATION_STATUS_FAILED,
          lastError,
        });
      }
      continue;
    }

    // Matching updatedAt as well as status makes the claim exclusive even for
    // a reclaimed "sending" row, whose status the claim does not change: a
    // second drain racing for the same row finds updatedAt moved and backs off.
    const claimed = await db.notificationDelivery.updateMany({
      where: {
        id: delivery.id,
        status: delivery.status,
        updatedAt: delivery.updatedAt,
      },
      data: {
        status: NOTIFICATION_STATUS_SENDING,
        attempts: { increment: 1 },
        lastError: null,
      },
    });

    if (claimed.count === 0) {
      continue;
    }

    const attempts = delivery.attempts + 1;
    const html = getPayloadString(delivery.payload, "html");
    const text = getPayloadString(delivery.payload, "text");

    try {
      if (!delivery.recipientEmail || !html || !text) {
        throw new Error("Delivery is missing recipient or rendered email body");
      }

      const sent = await sendEmailViaResend({
        to: delivery.recipientEmail,
        subject: delivery.subject,
        html,
        text,
        idempotencyKey: providerIdempotencyKey(delivery.id),
      });

      const updated = await db.notificationDelivery.update({
        where: { id: delivery.id },
        data: {
          status: NOTIFICATION_STATUS_SENT,
          provider: sent.provider,
          providerMessageId: sent.messageId,
          sentAt: new Date(),
          lastError: null,
        },
      });
      results.push(updated);
    } catch (error) {
      const err = toError(error);
      const willRetry = attempts < MAX_ATTEMPTS;
      const updated = await db.notificationDelivery.update({
        where: { id: delivery.id },
        data: {
          status: willRetry
            ? NOTIFICATION_STATUS_RETRYING
            : NOTIFICATION_STATUS_FAILED,
          lastError: err.message.slice(0, 1000),
          nextAttemptAt: willRetry ? getNextAttemptAt(attempts) : new Date(),
        },
      });
      results.push(updated);
    }
  }

  return results;
}
