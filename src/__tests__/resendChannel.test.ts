import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const sendMock = jest.fn(async (..._args: unknown[]) => ({
  data: { id: "email_1" },
  error: null,
}));

jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({ emails: { send: sendMock } })),
}));

jest.mock("@/env", () => ({
  env: {
    RESEND_API_KEY: "re_test",
    EMAIL_FROM: "Mesh Multisig <noreply@example.com>",
    EMAIL_REPLY_TO: undefined,
  },
}));

import { sendEmailViaResend } from "@/lib/notifications/channels/email/resend";

const message = {
  to: "one@example.com",
  subject: "Signature required",
  html: "<p>sign</p>",
  text: "sign",
};

describe("sendEmailViaResend", () => {
  beforeEach(() => {
    sendMock.mockClear();
  });

  it("forwards the delivery's idempotency key so the provider drops a duplicate send", async () => {
    await sendEmailViaResend({
      ...message,
      idempotencyKey: "notification-delivery/d1",
    });

    expect(sendMock).toHaveBeenCalledWith(
      {
        from: "Mesh Multisig <noreply@example.com>",
        to: "one@example.com",
        subject: "Signature required",
        html: "<p>sign</p>",
        text: "sign",
      },
      { idempotencyKey: "notification-delivery/d1" },
    );
  });

  it("sends without request options when no key is given", async () => {
    const result = await sendEmailViaResend(message);

    expect(sendMock.mock.calls[0]?.[1]).toBeUndefined();
    expect(result).toEqual({ provider: "resend", messageId: "email_1" });
  });
});
