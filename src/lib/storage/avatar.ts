import { isAvatarCid } from "@/lib/profile";
import { postImage } from "@/lib/storage/pinImage";

export const MAX_IMAGE_BYTES = 1024 * 1024;
export const PHOTO_TYPES = {
  "image/png": [],
  "image/jpeg": [],
  "image/webp": [],
} as const satisfies Record<string, never[]>;

export const INVALID_PHOTO =
  "Choose one PNG, JPEG or WebP file up to 1 MB.";
export const UNREADABLE_PHOTO =
  "This file could not be read as an image. Choose another photo.";

/**
 * Pin a profile photo and return its content ID.
 *
 * Profile photos stay local until Save. Never reuse a short-hash lookup as
 * proof of a photo's identity, or publish the user's original filename: the
 * route is told only `avatar.<ext>`.
 *
 * Every thrown Error carries a message written for the user, so the profile
 * form can show it as it is: an expired session, a rate limit and a file the
 * route refused each need a different action, and one generic "could not
 * upload" left the user guessing which. An aborted request rethrows the abort.
 */
export async function uploadAvatar(
  file: File,
  signal: AbortSignal,
): Promise<string> {
  if (!Object.hasOwn(PHOTO_TYPES, file.type) || file.size > MAX_IMAGE_BYTES) {
    throw new Error(INVALID_PHOTO);
  }
  // Decoding proves the bytes are an image before anything is published.
  // A browser without the API gets the generic advice, not "choose another
  // photo": the file is not what is wrong there.
  if (typeof createImageBitmap !== "function") {
    throw new Error("createImageBitmap is not available");
  }
  try {
    const image = await createImageBitmap(file);
    image.close();
  } catch {
    throw new Error(UNREADABLE_PHOTO);
  }
  const { cid } = await postImage(file, {
    filename: `avatar.${file.type.slice("image/".length)}`,
    signal,
  });
  if (!cid || !isAvatarCid(cid)) {
    throw new Error("Image upload failed: no valid content ID returned");
  }
  return cid;
}

const PHOTO_UPLOAD_FALLBACK =
  "Could not upload this photo. Check the file and your wallet connection, then try again.";

/**
 * The message to show for a failed `uploadAvatar`. Only the messages written
 * above reach the user; anything else (a browser API failing in an unexpected
 * way) keeps the generic advice rather than leaking its internal wording.
 */
export function photoUploadError(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (
    message === INVALID_PHOTO ||
    message === UNREADABLE_PHOTO ||
    message.startsWith("Image upload failed: ")
  ) {
    return message;
  }
  return PHOTO_UPLOAD_FALLBACK;
}
