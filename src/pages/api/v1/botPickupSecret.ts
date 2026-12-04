import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/server/db";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyStrictRateLimit } from "@/lib/security/requestGuards";

// The claim stores the bot's secret in plaintext until the bot collects it
// (lib/auth/claimBot), and collecting it needs nothing but the pendingBotId.
// Without a deadline a claimed-but-never-collected secret stays readable for
// as long as the row exists. Pickup therefore closes a day after the claim
// deadline (the registration's expiresAt, 30 minutes after register): a bot
// polling during the claim collects within seconds, and a day still covers the
// manual curl flow in scripts/bot-ref. Measured from expiresAt because the row
// has no claimedAt; a claim can only happen before expiresAt, so every claimed
// bot gets at least this long.
const PICKUP_GRACE_MS = 24 * 60 * 60 * 1000;

// cuid ids are 25 characters; anything far longer is not an id we issued and
// is rejected before it reaches the database.
const MAX_PENDING_BOT_ID_LENGTH = 64;

const PICKUP_EXPIRED_MESSAGE =
  "The pickup window has closed and the secret is no longer available (collected, or discarded uncollected); if the bot never received it, revoke the bot key in the app and register the bot again";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  addCorsCacheBustingHeaders(res);

  if (!applyStrictRateLimit(req, res, { keySuffix: "v1/botPickupSecret" })) {
    return;
  }

  await cors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  // --- Validate query param ---

  const { pendingBotId } = req.query;

  if (
    typeof pendingBotId !== "string" ||
    pendingBotId.length < 1 ||
    pendingBotId.length > MAX_PENDING_BOT_ID_LENGTH
  ) {
    return res.status(400).json({ error: "invalid_pickup_payload", message: "pendingBotId query parameter is required" });
  }

  // --- Load PendingBot and return secret ---

  try {
    const result = await db.$transaction(async (tx) => {
      const pendingBot = await tx.pendingBot.findUnique({
        where: { id: pendingBotId },
      });

      if (!pendingBot) {
        throw new PickupError(404, "not_found", "No pending bot found with that ID");
      }

      const now = Date.now();

      if (pendingBot.status !== "CLAIMED") {
        // An expired registration can never be claimed (claimBot refuses it),
        // so a polling bot should stop and re-register instead of polling a
        // 404 forever.
        if (pendingBot.expiresAt.getTime() < now) {
          throw new PickupError(
            410,
            "registration_expired",
            "Registration expired before it was claimed; register the bot again",
          );
        }
        throw new PickupError(404, "not_yet_claimed", "Bot has not been claimed yet");
      }

      const pickupClosed = pendingBot.expiresAt.getTime() + PICKUP_GRACE_MS < now;

      if (pendingBot.pickedUp || !pendingBot.secretCipher) {
        // After the window an empty row is either a collected secret or one
        // this endpoint discarded; the row cannot tell which, so say both
        // rather than implying someone else collected it.
        if (pickupClosed) {
          throw new PickupError(410, "pickup_expired", PICKUP_EXPIRED_MESSAGE);
        }
        throw new PickupError(410, "already_picked_up", "Secret has already been collected");
      }
      const secret = pendingBot.secretCipher;

      if (pickupClosed) {
        // Discard the stale secret instead of only refusing it. pickedUp is
        // set too, because botRegister refuses an address that still has a
        // CLAIMED, not-picked-up row — without it the bot could never
        // register again. This is a return, not a throw: throwing would roll
        // the discard back.
        await tx.pendingBot.update({
          where: { id: pendingBotId },
          data: { pickedUp: true, secretCipher: null },
        });
        return { expired: true as const };
      }

      // The claim stores the minted botKeyId on the PendingBot. Fall back to
      // the legacy BotUser-by-address lookup for rows claimed before that
      // column existed (address-less registrations have no BotUser yet).
      let botKeyId = pendingBot.botKeyId;
      if (!botKeyId && pendingBot.paymentAddress) {
        const botUser = await tx.botUser.findUnique({
          where: { paymentAddress: pendingBot.paymentAddress },
        });
        botKeyId = botUser?.botKeyId ?? null;
      }

      if (!botKeyId) {
        throw new PickupError(500, "internal_error", "Bot key not found");
      }

      // Mark as picked up and clear the secret. Conditional on the row still
      // holding it: two concurrent pickups both pass the read above (READ
      // COMMITTED), and only the one whose update lands may return the secret.
      const { count } = await tx.pendingBot.updateMany({
        where: { id: pendingBotId, pickedUp: false, secretCipher: { not: null } },
        data: {
          pickedUp: true,
          secretCipher: null,
        },
      });
      if (count !== 1) {
        throw new PickupError(410, "already_picked_up", "Secret has already been collected");
      }

      return {
        botKeyId,
        secret,
        // Null for address-less registrations; the bot binds an address at
        // its first botAuth.
        paymentAddress: pendingBot.paymentAddress,
      };
    });

    if ("expired" in result) {
      return res.status(410).json({
        error: "pickup_expired",
        message: PICKUP_EXPIRED_MESSAGE,
      });
    }

    return res.status(200).json(result);
  } catch (err) {
    if (err instanceof PickupError) {
      return res.status(err.status).json({ error: err.code, message: err.message });
    }
    console.error("botPickupSecret error:", err);
    return res.status(500).json({ error: "internal_error", message: "An unexpected error occurred" });
  }
}

class PickupError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "PickupError";
  }
}
