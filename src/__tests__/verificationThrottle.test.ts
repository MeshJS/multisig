import { describe, expect, it } from "@jest/globals";

import {
  VERIFY_MAX_SENDS_PER_EMAIL,
  VERIFY_MAX_SENDS_PER_SIGNER,
  VERIFY_RESEND_COOLDOWN_MS,
  recipientMailboxWhere,
  verificationSendBlockReason,
} from "@/lib/notifications/verificationThrottle";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const fresh = {
  lastSentForSignerAt: null,
  sentForSignerInWindow: 0,
  sentToEmailInWindow: 0,
};

describe("verificationSendBlockReason", () => {
  it("allows the first ever send", () => {
    expect(verificationSendBlockReason(fresh, NOW)).toBeNull();
  });

  it("blocks a resend inside the cooldown and says how long to wait", () => {
    const reason = verificationSendBlockReason(
      { ...fresh, lastSentForSignerAt: new Date(NOW - 15_000), sentForSignerInWindow: 1 },
      NOW,
    );
    expect(reason).toBe(
      "A verification email was just sent. You can send another in 45 seconds.",
    );
  });

  it("never tells the user to wait 0 seconds", () => {
    const reason = verificationSendBlockReason(
      {
        ...fresh,
        lastSentForSignerAt: new Date(NOW - VERIFY_RESEND_COOLDOWN_MS + 1),
        sentForSignerInWindow: 1,
      },
      NOW,
    );
    expect(reason).toMatch(/in 1 second\.$/);
  });

  it("allows a resend exactly when the cooldown ends", () => {
    expect(
      verificationSendBlockReason(
        {
          ...fresh,
          lastSentForSignerAt: new Date(NOW - VERIFY_RESEND_COOLDOWN_MS),
          sentForSignerInWindow: 1,
          sentToEmailInWindow: 1,
        },
        NOW,
      ),
    ).toBeNull();
  });

  it("blocks once this signer has used the 24h quota, even across different addresses", () => {
    // e.g. five sends to five typo'd addresses: no single address is over
    // its cap, the signer is.
    expect(
      verificationSendBlockReason(
        {
          lastSentForSignerAt: new Date(NOW - 60 * 60 * 1000),
          sentForSignerInWindow: VERIFY_MAX_SENDS_PER_SIGNER,
          sentToEmailInWindow: 0,
        },
        NOW,
      ),
    ).toBe(
      "You have requested too many verification emails for this wallet. Try again within 24 hours.",
    );
  });

  it("blocks a signer with no history when the recipient's quota is spent elsewhere", () => {
    // The case a fresh throwaway wallet creates: the per-signer counters are
    // empty, only the per-recipient one knows the stranger was already mailed.
    expect(
      verificationSendBlockReason(
        { ...fresh, sentToEmailInWindow: VERIFY_MAX_SENDS_PER_EMAIL },
        NOW,
      ),
    ).toBe(
      "Too many verification emails have been sent to this address. Try again within 24 hours.",
    );
  });

  it("allows the last send under both quotas", () => {
    expect(
      verificationSendBlockReason(
        {
          lastSentForSignerAt: new Date(NOW - 2 * 60 * 1000),
          sentForSignerInWindow: VERIFY_MAX_SENDS_PER_SIGNER - 1,
          sentToEmailInWindow: VERIFY_MAX_SENDS_PER_EMAIL - 1,
        },
        NOW,
      ),
    ).toBeNull();
  });
});

describe("recipientMailboxWhere", () => {
  const plusVariants = {
    OR: [
      { emailNormalized: "victim@example.com" },
      {
        AND: [
          { emailNormalized: { startsWith: "victim+" } },
          { emailNormalized: { endsWith: "@example.com" } },
        ],
      },
    ],
  };

  it("folds +tag variants of a plain address into one mailbox", () => {
    expect(recipientMailboxWhere("victim@example.com")).toEqual(plusVariants);
  });

  it("maps a +tag address to the same mailbox as its base", () => {
    expect(recipientMailboxWhere("victim+7@example.com")).toEqual(plusVariants);
  });

  it("does not let one user's base swallow a longer local part", () => {
    // "victimx@" must not be counted as "victim@": the startsWith clause
    // requires the "+" right after the base.
    const where = recipientMailboxWhere("victim@example.com");
    expect(JSON.stringify(where)).not.toContain('"startsWith":"victim"}');
  });

  it("escapes LIKE wildcards so an underscore matches only itself", () => {
    expect(recipientMailboxWhere("v_ctim@ex_ample.com")).toEqual({
      OR: [
        { emailNormalized: "v_ctim@ex_ample.com" },
        {
          AND: [
            { emailNormalized: { startsWith: "v\\_ctim+" } },
            { emailNormalized: { endsWith: "@ex\\_ample.com" } },
          ],
        },
      ],
    });
  });

  it("falls back to an exact match for malformed or tag-only local parts", () => {
    expect(recipientMailboxWhere("+tag@example.com")).toEqual({
      emailNormalized: "+tag@example.com",
    });
    expect(recipientMailboxWhere("no-at-sign")).toEqual({
      emailNormalized: "no-at-sign",
    });
  });
});
