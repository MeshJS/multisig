/**
 * Browser-side client for POST /api/pinata-storage/put.
 *
 * Every caller turns the returned URL into an on-chain anchor, so a failed pin
 * must stop the flow with a readable reason. The DRep register/update forms
 * used to read `url` from whatever JSON came back without checking the status:
 * a 401 (wallet session expired), 429 (rate limit) or 502 (Pinata down) left
 * the anchor URL `undefined`, and the certificate builder failed further down
 * with an error that said nothing about the upload.
 */

const PIN_ROUTE = "/api/pinata-storage/put";

/**
 * Our wording for a status. Used instead of the route's text for 401 and 429,
 * and as the fallback when a response has no `error` field. Shared with the
 * image pin client (src/lib/storage/pinImage.ts) so both say the same thing.
 */
export function describeStatus(status: number): string {
  if (status === 401) return "your wallet session is missing or expired — reconnect your wallet and try again";
  if (status === 429) return "too many uploads — wait a minute and try again";
  return `status ${status}`;
}

/**
 * Pin `value` (already-serialized JSON-LD) and return its gateway URL.
 *
 * `label` names the document in the thrown message ("Rationale upload failed:
 * …"), so a toast built from `error.message` tells the user which step broke.
 */
export async function pinJsonDocument(
  pathname: string,
  value: string,
  label: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(PIN_ROUTE, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pathname, value }),
    });
  } catch {
    throw new Error(`${label} upload failed: network error — check your connection and try again`);
  }

  if (!response.ok) {
    // The route's own `error` text is written for users, except for the two
    // statuses about the caller: its 401 ("connect and authorize a wallet
    // first") confuses a visibly connected user, and its 429 ("Too many
    // requests") is rewritten by getFriendlyError into "The network is busy".
    let detail = describeStatus(response.status);
    if (response.status !== 401 && response.status !== 429) {
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body?.error === "string" && body.error) detail = body.error;
      } catch {
        // keep the status wording
      }
    }
    throw new Error(`${label} upload failed: ${detail}`);
  }

  let url: unknown;
  try {
    ({ url } = (await response.json()) as { url?: unknown });
  } catch {
    url = undefined;
  }
  if (typeof url !== "string" || !url) {
    throw new Error(`${label} upload failed: no URL returned`);
  }
  return url;
}
