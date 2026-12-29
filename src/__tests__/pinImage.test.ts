import { afterEach, describe, expect, it, jest } from "@jest/globals";
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { IMAGE_PIN_ROUTE, pinImageFile, postImage, sha256Hex } from "@/lib/storage/pinImage";

// The image dropzone (DRep form, wallet info card) uploads through this
// helper. It must make exactly one request per upload — no pre-check against
// /api/pinata-storage/image/exists, which always answered "not there" — and
// turn every failure into a message the dropzone can show as it is.

const realFetch = global.fetch;

const BYTES = new TextEncoder().encode("\x89PNG fake image bytes");
const DIGEST = createHash("sha256").update(BYTES).digest("hex");

function pngFile(): File {
  return new File([BYTES], "avatar.png", { type: "image/png" });
}

function respond(status: number, body: unknown) {
  const fetchMock = jest.fn(async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

afterEach(() => {
  global.fetch = realFetch;
});

describe("sha256Hex", () => {
  it("is the lowercase hex SHA-256 of the bytes", async () => {
    await expect(sha256Hex(BYTES.buffer.slice(0) as ArrayBuffer)).resolves.toBe(DIGEST);
  });
});

describe("pinImageFile", () => {
  it("uploads in a single request and returns the URL with the file's digest", async () => {
    const fetchMock = respond(200, { url: "https://gw/ipfs/bafyimg", cid: "bafyimg" });

    await expect(pinImageFile(pngFile())).resolves.toEqual({
      url: "https://gw/ipfs/bafyimg",
      digest: DIGEST,
    });

    // One round-trip: the upload. No existence check before it.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(IMAGE_PIN_ROUTE);
    expect(init.method).toBe("POST");
  });

  it("sends the fields the route requires: file, shortHash and filename", async () => {
    const fetchMock = respond(200, { url: "https://gw/ipfs/bafyimg" });

    await pinImageFile(pngFile());

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const form = init.body as FormData;
    expect(form.get("shortHash")).toBe(DIGEST.slice(-10));
    expect(form.get("filename")).toBe("avatar.png");
    const sent = form.get("file") as File;
    expect(Buffer.from(await sent.arrayBuffer())).toEqual(Buffer.from(BYTES));
  });

  it("shows the route's own reason for a rejected file", async () => {
    respond(415, { error: "Only image uploads are accepted" });

    await expect(pinImageFile(pngFile())).rejects.toThrow(
      "Image upload failed: Only image uploads are accepted",
    );
  });

  it("tells a 401 caller to reconnect instead of repeating the route's wording", async () => {
    respond(401, { error: "Unauthorized - connect and authorize a wallet first" });

    await expect(pinImageFile(pngFile())).rejects.toThrow(
      /Image upload failed: your wallet session is missing or expired/,
    );
  });

  it("names a rate limit as such", async () => {
    respond(429, { error: "Too many requests" });

    await expect(pinImageFile(pngFile())).rejects.toThrow(
      /Image upload failed: too many uploads/,
    );
  });

  it("falls back to the status when the error body is not JSON (a platform 413)", async () => {
    respond(413, "Request Entity Too Large");

    await expect(pinImageFile(pngFile())).rejects.toThrow("Image upload failed: status 413");
  });

  it("reports a network failure as one, not as a server error", async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await expect(pinImageFile(pngFile())).rejects.toThrow(/Image upload failed: network error/);
  });

  it("throws rather than returning an empty URL when a 200 carries none", async () => {
    respond(200, { cid: "bafyimg" });

    await expect(pinImageFile(pngFile())).rejects.toThrow("Image upload failed: no URL returned");
  });
});

// postImage is the one request every pinning caller shares, so the profile
// photo upload reports failures exactly as the dropzone does.
describe("postImage", () => {
  it("returns both the URL and the CID the route answered", async () => {
    respond(200, { url: "https://gw/ipfs/bafyimg", cid: "bafyimg" });

    await expect(postImage(pngFile())).resolves.toEqual({
      url: "https://gw/ipfs/bafyimg",
      cid: "bafyimg",
      digest: DIGEST,
    });
  });

  it("sends a caller-chosen filename instead of the file's own name", async () => {
    const fetchMock = respond(200, { cid: "bafyimg" });

    await postImage(pngFile(), { filename: "avatar.png" });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const form = init.body as FormData;
    expect(form.get("filename")).toBe("avatar.png");
    expect((form.get("file") as File).name).toBe("avatar.png");
  });

  it("leaves out a field the route did not return instead of inventing one", async () => {
    respond(200, { url: "https://gw/ipfs/bafyimg" });

    await expect(postImage(pngFile())).resolves.toEqual({
      url: "https://gw/ipfs/bafyimg",
      cid: undefined,
      digest: DIGEST,
    });
  });

  it("rethrows the caller's own abort rather than calling it a network error", async () => {
    const controller = new AbortController();
    const abort = new DOMException("The operation was aborted.", "AbortError");
    global.fetch = jest.fn(async () => {
      controller.abort();
      throw abort;
    }) as unknown as typeof fetch;

    await expect(postImage(pngFile(), { signal: controller.signal })).rejects.toBe(abort);
  });

  it("forwards the signal so cancelling stops the upload", async () => {
    const fetchMock = respond(200, { cid: "bafyimg" });
    const controller = new AbortController();

    await postImage(pngFile(), { signal: controller.signal });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });
});

// The dropzone itself cannot be rendered in jest's node environment (no jsdom
// or testing-library in this repo), so its two wiring guarantees are pinned at
// source level: it uploads through pinImageFile only, and it marks the new URL
// as already hashed before setting it, so the "image from URL" effect does not
// download the just-pinned file again (and clear the preview when the gateway
// has not caught up yet).
describe("ImgDragAndDrop wiring", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "src/components/common/ImgDragAndDrop.tsx"),
    "utf8",
  );

  it("does not call the always-false existence route", () => {
    expect(source).not.toContain("image/exists");
    expect(source).toContain("pinImageFile(file)");
  });

  it("records the uploaded URL as hashed before handing it to the URL effect", () => {
    const upload = source.slice(source.indexOf("pinImageFile(file)"));
    const marked = upload.indexOf("lastComputedUrlRef.current = url");
    const set = upload.indexOf("setFilePath(url)");
    expect(marked).toBeGreaterThan(-1);
    expect(set).toBeGreaterThan(marked);
    // ...which only helps while the effect still skips URLs already hashed.
    expect(source).toContain("filePath !== lastComputedUrlRef.current");
  });

  it("drops the result of a URL download once the field holds another URL", () => {
    const effect = source.slice(source.indexOf("hashRunRef.current += 1"));
    // Checked after every await, and before reporting a digest or an error.
    expect(effect.indexOf("if (stale()) return;")).toBeGreaterThan(-1);
    expect(effect.indexOf("if (stale()) return;")).toBeLessThan(
      effect.indexOf("onImageUpload(filePath, urlDigest)"),
    );
    const catchBlock = effect.slice(effect.indexOf("} catch (err) {"));
    expect(catchBlock.indexOf("if (stale()) return;")).toBeLessThan(
      catchBlock.indexOf("setImageUrl(null)"),
    );
  });
});
