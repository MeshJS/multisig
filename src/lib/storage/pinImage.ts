/**
 * Browser-side client for POST /api/pinata-storage/image/put, used by the
 * image dropzone (DRep form, wallet info card).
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

/**
 * Pin `file` and return its gateway URL with the digest of the bytes sent.
 *
 * Throws an Error whose message is written for the user ("Image upload
 * failed: …"), so the caller can show `error.message` as it is.
 */
export async function pinImageFile(file: File): Promise<PinnedImage> {
  const digest = await sha256Hex(await file.arrayBuffer());

  const formData = new FormData();
  formData.append("file", file);
  // The route requires the field; it names nothing server-side any more.
  formData.append("shortHash", digest.slice(-10));
  formData.append("filename", file.name);

  let response: Response;
  try {
    response = await fetch(IMAGE_PIN_ROUTE, { method: "POST", body: formData });
  } catch {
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
      } catch {
        // keep the status wording
      }
    }
    throw new Error(`Image upload failed: ${detail}`);
  }

  let url: unknown;
  try {
    ({ url } = (await response.json()) as { url?: unknown });
  } catch {
    url = undefined;
  }
  if (typeof url !== "string" || !url) {
    throw new Error("Image upload failed: no URL returned");
  }
  return { url, digest };
}
