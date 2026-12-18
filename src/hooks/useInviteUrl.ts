import { useSyncExternalStore } from "react";

import { SITE_URL } from "@/lib/seo";
import { currentOrigin, inviteUrlFor } from "@/utils/inviteUrl";

// The origin never changes while the page is open, so there is nothing to
// subscribe to.
const subscribe = () => () => {};

/**
 * Invite URL for rendering. During server rendering and hydration it answers
 * with the configured site URL, so the markup matches what the server sent;
 * right after hydration React re-renders with the browser's own origin.
 * Calling `inviteUrlFor` directly in render would make the server and the
 * first client render disagree on any deployment whose NEXT_PUBLIC_SITE_URL is
 * not its own origin (preprod, local dev) — a hydration mismatch.
 *
 * Event handlers (copy to clipboard) can call `inviteUrlFor` directly: they
 * only ever run in the browser.
 */
export function useInviteUrl(walletId: string | undefined): string {
  const origin = useSyncExternalStore(subscribe, currentOrigin, () => SITE_URL);
  return inviteUrlFor(walletId ?? "", origin);
}
