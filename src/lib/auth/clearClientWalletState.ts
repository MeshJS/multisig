/**
 * Remove browser-side traces of the last connected wallet so that, after
 * logout, nothing auto-reconnects and the user has to authorize again.
 * Mesh persists the connected wallet under `mesh-wallet-persist`; the UTXOS
 * store persists its network id under `utxos-state`.
 */
export function clearClientWalletState() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem("mesh-wallet-persist");
    localStorage.removeItem("utxos-state");
  } catch (error) {
    console.error("[Logout] Failed to clear persisted wallet state:", error);
  }
}

/**
 * End a logout with exactly ONE full-page navigation to "/".
 *
 * A hard load is what actually drops the in-memory wallet, tRPC cache and
 * zustand state, so a client-side `router.push` alone is not enough. Logout
 * used to do both: `router.push("/")` and then `router.reload()` from a 1 s
 * timer. That timer outlived the push and fired into whatever the user (or a
 * test) navigated to next, yanking them back to "/" — the cause of the
 * intermittent "navigation interrupted by another navigation to /" failure in
 * the contacts logout e2e spec. One navigation has no second step to race
 * against, and it loads "/" even when the user is already there.
 *
 * `replace`, not `assign`: an assigned navigation leaves the logged-in page in
 * history and, eligible for the back-forward cache, Back would restore it with
 * the previous account's in-memory profile and contacts. A replaced document
 * is not kept, so Back cannot return to the session that was just ended.
 */
export function reloadHomeAfterLogout() {
  if (typeof window === "undefined") return;
  window.location.replace("/");
}
