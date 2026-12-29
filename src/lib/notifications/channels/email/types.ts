export type EmailMessage = {
  to: string;
  subject: string;
  html: string;
  text: string;
  /**
   * Forwarded to the provider so a resend of the same delivery (a retry, or a
   * row reclaimed after the worker died mid-send) cannot email twice.
   */
  idempotencyKey?: string;
};

export type EmailSendResult = {
  provider: "resend";
  messageId: string;
};
