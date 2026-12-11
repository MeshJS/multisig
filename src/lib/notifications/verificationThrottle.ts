/**
 * Send limits for the "verify your email" message.
 *
 * Any wallet signer can save any address as their notification email and ask
 * for a verification mail to be sent to it — the address is unverified by
 * definition at that point. Without limits that is an open relay: create a
 * 1-of-1 wallet, save a stranger's address, and call `sendVerificationEmail`
 * in a loop, and the project's Resend sender mails them (with a wallet name the
 * caller chose) as fast as the generic tRPC limit allows, burning quota and
 * the sending domain's reputation.
 *
 * The counts come from `EmailVerificationToken` rows, one per send, so the
 * limits hold across serverless instances — unlike the in-memory per-IP
 * limiter, which a caller resets by landing on a fresh instance.
 */

/** Gap between two sends for the same signer — long enough to stop a loop,
 *  short enough that "I didn't get it, resend" works on a second try. */
export const VERIFY_RESEND_COOLDOWN_MS = 60 * 1000;
export const VERIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Per (wallet, signer) per window. A real person needs one or two. */
export const VERIFY_MAX_SENDS_PER_SIGNER = 5;
/**
 * Per recipient address per window, across every wallet. This is the limit
 * that protects a stranger's inbox: the per-signer one alone is bypassed by
 * creating more wallets.
 */
export const VERIFY_MAX_SENDS_PER_EMAIL = 5;

export type VerificationSendHistory = {
  /** Most recent send for this (wallet, signer), if any. */
  lastSentForSignerAt: Date | null;
  /** Sends for this (wallet, signer) within VERIFY_WINDOW_MS. */
  sentForSignerInWindow: number;
  /** Sends to this normalized email, any wallet, within VERIFY_WINDOW_MS. */
  sentToEmailInWindow: number;
};

/**
 * Returns why another verification email may not be sent now, or null when it
 * may. The message is shown to the signer as-is.
 */
export function verificationSendBlockReason(
  history: VerificationSendHistory,
  now: number = Date.now(),
): string | null {
  if (history.lastSentForSignerAt) {
    const elapsed = now - history.lastSentForSignerAt.getTime();
    if (elapsed < VERIFY_RESEND_COOLDOWN_MS) {
      const seconds = Math.max(
        1,
        Math.ceil((VERIFY_RESEND_COOLDOWN_MS - elapsed) / 1000),
      );
      return `A verification email was just sent. You can send another in ${seconds} second${seconds === 1 ? "" : "s"}.`;
    }
  }
  // The window is rolling, hence "within 24 hours" rather than "tomorrow".
  if (history.sentToEmailInWindow >= VERIFY_MAX_SENDS_PER_EMAIL) {
    return "Too many verification emails have been sent to this address. Try again within 24 hours.";
  }
  if (history.sentForSignerInWindow >= VERIFY_MAX_SENDS_PER_SIGNER) {
    return "You have requested too many verification emails for this wallet. Try again within 24 hours.";
  }
  return null;
}

/**
 * Prisma filter for every stored address that delivers to the same mailbox as
 * `emailNormalized` through sub-addressing: `name@host`, `name+a@host`,
 * `name+b@host`. Without it the per-recipient cap restarts for each `+tag`
 * variant while every mail still lands in one inbox. (Provider-specific
 * aliases such as Gmail's ignored dots are not folded — the per-signer cap
 * and cooldown still bound those.)
 */
/**
 * Prisma passes startsWith/endsWith to Postgres LIKE without escaping, so a
 * `_` or `%` in an address would act as a wildcard and match other people's
 * mailboxes (measured: "v_ctim+" matched "victim+1@…"). Backslash is
 * Postgres' default LIKE escape character.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function recipientMailboxWhere(emailNormalized: string) {
  const at = emailNormalized.lastIndexOf("@");
  if (at <= 0) return { emailNormalized };
  const local = emailNormalized.slice(0, at);
  const domain = emailNormalized.slice(at + 1);
  const base = local.split("+")[0];
  if (!base) return { emailNormalized };
  return {
    OR: [
      { emailNormalized: `${base}@${domain}` },
      {
        AND: [
          { emailNormalized: { startsWith: `${escapeLike(base)}+` } },
          { emailNormalized: { endsWith: `@${escapeLike(domain)}` } },
        ],
      },
    ],
  };
}
