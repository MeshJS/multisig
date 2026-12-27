import { timingSafeEqual } from "crypto";
import type { PrismaClient } from "@prisma/client";
import {
  generateBotKeySecret,
  hashBotKeySecret,
  sha256,
  BOT_SCOPES,
  type BotScope,
} from "@/lib/auth/botKey";

const MAX_CLAIM_ATTEMPTS = 3;

export class ClaimError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "ClaimError";
  }
}

export interface ClaimBotInput {
  pendingBotId: string;
  claimCode: string;
  approvedScopes?: BotScope[] | null;
  ownerAddress: string;
}

export interface ClaimBotResult {
  botKeyId: string;
  /**
   * Null when the bot registered without a payment address: the BotUser is
   * only created at the bot's first /api/v1/botAuth, which binds the address.
   */
  botId: string | null;
  name: string;
  scopes: BotScope[];
}

type TxClient = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

/**
 * What a claim transaction hands back. A rejection is returned rather than
 * thrown when the transaction made writes that must survive it: throwing
 * inside `$transaction` rolls everything back, and that is how the
 * failed-attempt counter used to be undone on every wrong code, so the
 * MAX_CLAIM_ATTEMPTS lockout never engaged.
 */
export type ClaimOutcome =
  | { ok: true; result: ClaimBotResult }
  | { ok: false; error: ClaimError };

/**
 * Claim a registered bot: runs performClaim in one transaction and throws the
 * ClaimError of a rejected claim only after that transaction has committed.
 * Both claim paths (REST botClaim and the bot.claimBot tRPC mutation) use it.
 */
export async function claimBot(
  db: Pick<PrismaClient, "$transaction">,
  input: ClaimBotInput,
): Promise<ClaimBotResult> {
  // Claims on one registration queue behind each other's row lock (see
  // performClaim), and the pool is small; give a queued claim longer than
  // Prisma's 2 s default to get a connection before it fails with P2028.
  const outcome = await db.$transaction((tx) => performClaim(tx, input), {
    maxWait: 10_000,
  });
  if (!outcome.ok) throw outcome.error;
  return outcome.result;
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

/**
 * Core claim logic. Must run inside a Prisma transaction — use claimBot() —
 * so a claim that fails part-way leaves nothing behind. Throws ClaimError for
 * rejections that write nothing; returns `{ ok: false }` for a wrong code,
 * whose attempt has to be committed.
 */
export async function performClaim(
  tx: TxClient,
  input: ClaimBotInput,
): Promise<ClaimOutcome> {
  const { pendingBotId, claimCode, approvedScopes, ownerAddress } = input;
  const incomingHash = sha256(claimCode);

  // Load PendingBot
  const pendingBot = await tx.pendingBot.findUnique({
    where: { id: pendingBotId },
    include: { claimToken: true },
  });

  if (!pendingBot) {
    throw new ClaimError(404, "bot_not_found", "Bot not found or registration expired");
  }

  if (pendingBot.status === "CLAIMED") {
    throw new ClaimError(409, "bot_already_claimed", "This bot has already been claimed");
  }

  if (pendingBot.expiresAt < new Date()) {
    throw new ClaimError(409, "invalid_or_expired_claim_code", "Registration has expired");
  }

  const claimToken = pendingBot.claimToken;
  if (!claimToken || claimToken.consumedAt) {
    throw new ClaimError(409, "invalid_or_expired_claim_code", "Claim token not found or already consumed");
  }

  if (claimToken.expiresAt < new Date()) {
    throw new ClaimError(409, "invalid_or_expired_claim_code", "Claim code has expired");
  }

  if (claimToken.attempts >= MAX_CLAIM_ATTEMPTS) {
    throw new ClaimError(409, "claim_locked_out", "Too many failed attempts. Ask the bot to re-register.");
  }

  // Spend one attempt before the code is compared. The checks above read a
  // snapshot that a concurrent claim may already have outdated; this
  // conditional update is what decides. Its row lock is held until the
  // transaction ends, so claims on the same registration run one after the
  // other: a second right code finds the token consumed instead of minting a
  // second BotKey, and parallel wrong guesses cannot get past the limit.
  const reserved = await tx.botClaimToken.updateMany({
    where: { id: claimToken.id, consumedAt: null, attempts: { lt: MAX_CLAIM_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (reserved.count !== 1) {
    const current = await tx.botClaimToken.findUnique({
      where: { id: claimToken.id },
      select: { consumedAt: true },
    });
    if (!current) {
      // Registration cleanup deleted the row while this claim waited for it.
      throw new ClaimError(404, "bot_not_found", "Bot not found or registration expired");
    }
    if (current.consumedAt) {
      throw new ClaimError(409, "bot_already_claimed", "This bot has already been claimed");
    }
    throw new ClaimError(409, "claim_locked_out", "Too many failed attempts. Ask the bot to re-register.");
  }

  // Constant-time hash comparison
  const storedBuf = Buffer.from(claimToken.tokenHash, "hex");
  const incomingBuf = Buffer.from(incomingHash, "hex");

  let hashMatch = false;
  if (storedBuf.length === incomingBuf.length) {
    hashMatch = timingSafeEqual(storedBuf, incomingBuf);
  }

  if (!hashMatch) {
    // Returned, not thrown, so the spent attempt commits.
    return {
      ok: false,
      error: new ClaimError(409, "invalid_or_expired_claim_code", "Invalid claim code"),
    };
  }

  // Parse requested scopes
  const requestedScopes = JSON.parse(pendingBot.requestedScopes) as BotScope[];

  // Determine final scopes — default to requested if not narrowed
  const scopes = approvedScopes ?? requestedScopes;

  // Validate approvedScopes is a subset of requestedScopes
  const invalidScopes = scopes.filter((s) => !requestedScopes.includes(s));
  if (invalidScopes.length > 0) {
    throw new ClaimError(400, "invalid_claim_payload", "approvedScopes must be a subset of requestedScopes");
  }

  // Generate secret and create BotKey + BotUser
  const secret = generateBotKeySecret();
  const keyHash = hashBotKeySecret(secret);

  const botKey = await tx.botKey.create({
    data: {
      ownerAddress,
      name: pendingBot.name,
      keyHash,
      scope: JSON.stringify(scopes),
    },
  });

  // Address-less registrations defer BotUser creation to the bot's first
  // botAuth, which upserts by botKeyId with the address the bot presents.
  let botUser = null;
  if (pendingBot.paymentAddress) {
    try {
      botUser = await tx.botUser.create({
        data: {
          botKeyId: botKey.id,
          paymentAddress: pendingBot.paymentAddress,
          stakeAddress: pendingBot.stakeAddress,
          displayName: pendingBot.name,
        },
      });
    } catch (error) {
      // botRegister refuses an address that is already bound, but another
      // registration with the same address can be claimed (or bound at its
      // first botAuth) in the meantime. That is the same conflict, so say so
      // instead of answering 500; the throw rolls the BotKey back with it.
      if (isUniqueViolation(error)) {
        throw new ClaimError(
          409,
          "address_already_registered",
          "This bot's address is already registered to another bot",
        );
      }
      throw error;
    }
  }

  // Update PendingBot. Storing botKeyId lets pickup resolve the key directly
  // instead of via BotUser-by-address (which address-less bots don't have yet).
  await tx.pendingBot.update({
    where: { id: pendingBotId },
    data: {
      status: "CLAIMED",
      claimedBy: ownerAddress,
      botKeyId: botKey.id,
      secretCipher: secret, // Store plain secret for one-time pickup
    },
  });

  // Mark claim token consumed
  await tx.botClaimToken.update({
    where: { id: claimToken.id },
    data: { consumedAt: new Date() },
  });

  return {
    ok: true,
    result: {
      botKeyId: botKey.id,
      botId: botUser?.id ?? null,
      name: pendingBot.name,
      scopes,
    },
  };
}
