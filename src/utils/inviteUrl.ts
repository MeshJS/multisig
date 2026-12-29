import { SITE_URL } from "@/lib/seo";

/**
 * Origin of the deployment the page is running on.
 *
 * Invite links must point at the deployment that holds the draft: a NewWallet
 * row lives in that deployment's database only, so an invite created on
 * preprod, a local dev server or a self-hosted instance and handed out as a
 * multisig.meshjs.dev link opens "wallet not found" for every invitee.
 *
 * In the browser the current origin is that deployment by definition. Without
 * a window (server rendering, API routes) the configured site URL
 * (NEXT_PUBLIC_SITE_URL, production by default) is the best available answer.
 */
export function currentOrigin(): string {
  return typeof window !== "undefined" ? window.location.origin : SITE_URL;
}

/** Shareable invite URL for a NewWallet draft on the given (or current) origin. */
export function inviteUrlFor(walletId: string, origin: string = currentOrigin()): string {
  return `${origin}/wallets/invite/${encodeURIComponent(walletId)}`;
}
