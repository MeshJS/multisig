import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { base58 } from "@scure/base";
import {
  INVALID_PHOTO,
  MAX_IMAGE_BYTES,
  UNREADABLE_PHOTO,
  photoUploadError,
  uploadAvatar,
} from "@/lib/storage/avatar";
import { IMAGE_PIN_ROUTE } from "@/lib/storage/pinImage";

// The profile form shows whatever uploadAvatar throws. Each failure needs a
// different action from the user — reconnect, wait, pick another file — so
// each must arrive with its own wording, and never as a JSON parse error.

const CID = base58.encode(Uint8Array.from([0x12, 32, ...new Uint8Array(32)]));
const realFetch = global.fetch;
const g = globalThis as { createImageBitmap?: unknown };
const realBitmap = g.createImageBitmap;

function photo(type = "image/png", size = 16): File {
  return new File([new Uint8Array(size)], "holiday-at-home.png", { type });
}

function respond(status: number, body: unknown) {
  const fetchMock = jest.fn(async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return photoUploadError(err);
  }
  throw new Error("expected the upload to fail");
}

beforeEach(() => {
  g.createImageBitmap = jest.fn(async () => ({ close: () => undefined }));
});

afterEach(() => {
  global.fetch = realFetch;
  g.createImageBitmap = realBitmap;
});

describe("uploadAvatar", () => {
  it("pins the photo under a neutral name and returns its CID", async () => {
    const fetchMock = respond(200, { url: `https://gw/ipfs/${CID}`, cid: CID });

    await expect(uploadAvatar(photo("image/webp"), new AbortController().signal)).resolves.toBe(CID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(IMAGE_PIN_ROUTE);
    // The user's own filename is never published.
    const form = init.body as FormData;
    expect(form.get("filename")).toBe("avatar.webp");
    expect((form.get("file") as File).name).toBe("avatar.webp");
  });

  it("refuses a wrong type or an oversized file before any request", async () => {
    const fetchMock = respond(200, { cid: CID });
    const signal = new AbortController().signal;

    expect(await failure(uploadAvatar(photo("image/gif"), signal))).toBe(INVALID_PHOTO);
    expect(await failure(uploadAvatar(photo("image/png", MAX_IMAGE_BYTES + 1), signal))).toBe(
      INVALID_PHOTO,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says a file that does not decode is not a readable image, and publishes nothing", async () => {
    const fetchMock = respond(200, { cid: CID });
    g.createImageBitmap = jest.fn(async () => {
      throw new DOMException("The source image could not be decoded.", "InvalidStateError");
    });

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toBe(
      UNREADABLE_PHOTO,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not blame the file when the browser cannot decode images at all", async () => {
    const fetchMock = respond(200, { cid: CID });
    g.createImageBitmap = undefined;

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toMatch(
      /^Could not upload this photo/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rethrows the abort when the user cancels while the answer is being read", async () => {
    const controller = new AbortController();
    const abort = new DOMException("The operation was aborted.", "AbortError");
    global.fetch = jest.fn(async () => {
      const response = new Response("{}", { status: 200 });
      response.json = async () => {
        controller.abort();
        throw abort;
      };
      return response;
    }) as unknown as typeof fetch;

    await expect(uploadAvatar(photo(), controller.signal)).rejects.toBe(abort);
  });

  it("tells an expired session to reconnect", async () => {
    respond(401, { error: "Unauthorized - connect and authorize a wallet first" });

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toMatch(
      /^Image upload failed: your wallet session is missing or expired/,
    );
  });

  it("names a rate limit as such", async () => {
    respond(429, { error: "Too many requests" });

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toMatch(
      /^Image upload failed: too many uploads/,
    );
  });

  it("keeps the status for a platform 413 whose body is not JSON", async () => {
    respond(413, "Request Entity Too Large");

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toBe(
      "Image upload failed: status 413",
    );
  });

  it("shows the route's own reason for a refused file", async () => {
    respond(415, { error: "Only image uploads are accepted" });

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toBe(
      "Image upload failed: Only image uploads are accepted",
    );
  });

  it("rejects a success that carries no usable CID", async () => {
    respond(200, { url: "https://gw/ipfs/whatever", cid: "https://evil.example/x.png" });

    expect(await failure(uploadAvatar(photo(), new AbortController().signal))).toBe(
      "Image upload failed: no valid content ID returned",
    );
  });
});

describe("photoUploadError", () => {
  it("keeps the generic advice for an error it did not write", () => {
    const generic = photoUploadError(new TypeError("crypto.subtle is undefined"));
    expect(generic).toMatch(/^Could not upload this photo/);
    expect(photoUploadError("not an error")).toBe(generic);
  });
});
