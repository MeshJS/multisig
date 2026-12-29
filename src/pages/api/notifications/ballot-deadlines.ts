import type { NextApiRequest, NextApiResponse } from "next";

import { db } from "@/server/db";
import { enqueueBallotDeadlineReminders } from "@/lib/notifications/ballotDeadlines";
import { notificationsEmailEnabled } from "@/lib/notifications/center";
import {
  DRAIN_TIME_BUDGET_MS,
  drainNotificationOutbox,
} from "@/lib/notifications/worker";
import { authorizeSchedulerRequest } from "@/lib/notifications/schedulerAuth";

/**
 * Scheduled entry point (see .github/workflows/ballot-deadline-reminders.yml):
 * scans ballots for proposals whose voting deadline is within 48h, enqueues
 * reminder emails, then drains the outbox. Shares the drain secret.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (!authorizeSchedulerRequest(req, res, "notifications/ballot-deadlines")) {
    return;
  }

  // Skip the chain lookups entirely when nothing could be sent anyway.
  if (!notificationsEmailEnabled()) {
    return res.status(200).json({ emailEnabled: false, remindersEnqueued: 0, drained: 0 });
  }

  const startedAt = Date.now();
  try {
    const scan = await enqueueBallotDeadlineReminders(db);
    // The chain scan already spent part of the function's 60s; the drain only
    // gets what is left of its budget so it stops claiming in time.
    const deliveries =
      scan.remindersEnqueued > 0
        ? await drainNotificationOutbox(db, {
            limit: 100,
            timeBudgetMs: Math.max(
              0,
              DRAIN_TIME_BUDGET_MS - (Date.now() - startedAt),
            ),
          })
        : [];
    return res.status(200).json({
      emailEnabled: true,
      ...scan,
      drained: deliveries.length,
    });
  } catch (error) {
    console.error("Ballot deadline reminder scan failed", error);
    return res.status(500).json({ error: "Ballot deadline reminder scan failed" });
  }
}
