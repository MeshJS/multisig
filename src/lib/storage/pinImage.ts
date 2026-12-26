/**
 * Browser-side client for POST /api/pinata-storage/image/put, used by the
 * image dropzone (DRep form, wallet info card) and the profile photo upload
 * (src/lib/storage/avatar.ts).
 *
 * WHY this is its own module: the dropzone used to do three things per upload
 * that cost time or lost information —
 *   1. it asked /api/pinata-storage/image/exists first. That route has no
 *      lookup behind it and always answers `{ exists: false }`, so every upload
 *      waited one full round-trip for nothing before it could start;
 *   2. it threw away the route's error text and showed "Failed to upload
 *      image." for everything — an expired session, a rate limit and an
 *      oversized file all looked alike;
 *   3. (in the component) it handed the new URL to the "image from URL"
 *      effect, which downloaded the just-pinned file again from the gateway
 *      to hash bytes it had already hashed — see ImgDragAndDrop.
 * The upload itself is unchanged: same route, same form fields.
 */

import { describeStatus } from "@/lib/governance/pinDocument";

export const IMAGE_PIN_ROUTE = "/api/pinata-storage/image/put";

export type PinnedImage = {
  /** Gateway URL the route returned. */
  url: string;
  /** Lowercase hex SHA-256 of the file's bytes — what the caller anchors. */
  digest: string;
};

/** Lowercase hex SHA-256 of `bytes`. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** What the route answered for one upload, with the digest of the bytes sent. */
export type ImageUpload = {
  url?: string;
  cid?: string;
  digest: string;
};

/**
 * POST `file` to the pin route once and return what it answered.
 *
 * Every pinning caller goes through here so they all report failures the same
 * way: the profile photo upload used to carry its own copy of this request,
 * which parsed every error body as JSON — a platform 413 or an HTML 502 then
 * surfaced as a JSON syntax error — and which could not tell an expired
 * session or a rate limit from a bad file.
 *
 * Throws an Error whose message is written for the user ("Image upload
 * failed: …"). Once the caller's signal has aborted — during the request or
 * while the body is read — the abort itself is rethrown, so a caller that
 * cancelled can recognise its own cancellation instead of showing an error.
 */
export async function postImage(
  file: File,
  options: { filename?: string; signal?: AbortSignal } = {},
): Promise<ImageUpload> {
  const digest = await sha256Hex(await file.arrayBuffer());
  const filename = options.filename ?? file.name;

  const formData = new FormData();
  formData.append("file", file, filename);
  // The route requires the field; it names nothing server-side any more.
  formData.append("shortHash", digest.slice(-10));
  formData.append("filename", filename);

  let response: Response;
  try {
    response = await fetch(IMAGE_PIN_ROUTE, {
      method: "POST",
      body: formData,
      signal: options.signal,
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new Error("Image upload failed: network error — check your connection and try again");
  }

  if (!response.ok) {
    // As in pinJsonDocument: the route's text is written for users except on
    // 401 and 429, which describe the caller and read better in our words.
    // A 413 from the platform (body over its own limit) may not be JSON, so
    // a body that does not parse keeps the status wording.
    let detail = describeStatus(response.status);
    if (response.status !== 401 && response.status !== 429) {
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body?.error === "string" && body.error) detail = body.error;
      } catch (err) {
        if (options.signal?.aborted) throw err;
        // keep the status wording
      }
    }
    throw new Error(`Image upload failed: ${detail}`);
  }

  let body: { url?: unknown; cid?: unknown } = {};
  try {
    body = ((await response.json()) as typeof body) ?? {};
  } catch (err) {
    if (options.signal?.aborted) throw err;
    // an unreadable 200 carries neither field; callers check the one they need
  }
  return {
    url: typeof body.url === "string" && body.url ? body.url : undefined,
    cid: typeof body.cid === "string" && body.cid ? body.cid : undefined,
    digest,
  };
}

/**
 * Pin `file` and return its gateway URL with the digest of the bytes sent.
 *
 * Throws an Error whose message is written for the user ("Image upload
 * failed: …"), so the caller can show `error.message` as it is.
 */
export async function pinImageFile(file: File): Promise<PinnedImage> {
  const { url, digest } = await postImage(file);
  if (!url) {
    throw new Error("Image upload failed: no URL returned");
  }
  return { url, digest };
}
