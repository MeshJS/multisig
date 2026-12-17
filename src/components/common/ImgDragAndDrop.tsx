import { useState, useRef, useEffect } from "react";
import { useDropzone } from "react-dropzone";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import Image from "next/image"; // Using next/image for optimized images
import { pinImageFile } from "@/lib/storage/pinImage";

interface ImgDragAndDropProps {
  onImageUpload: (url: string, digest: string) => void;
  initialUrl?: string | null;
}

export default function ImgDragAndDrop({ onImageUpload, initialUrl }: ImgDragAndDropProps) {
  const [uploading, setUploading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(initialUrl ?? null);
  const [filePath, setFilePath] = useState<string>(initialUrl ?? "");
  const [digest, setDigest] = useState<string>("");
  const lastComputedUrlRef = useRef<string>("");
  // URL currently being downloaded for hashing, and a counter that marks
  // older downloads stale (see the URL effect below).
  const hashingUrlRef = useRef<string>("");
  const hashRunRef = useRef(0);

  // Update state when initialUrl changes
  useEffect(() => {
    if (initialUrl) {
      setImageUrl(initialUrl);
      setFilePath(initialUrl);
    }
  }, [initialUrl]);

  async function handleDropAsync(acceptedFiles: File[]): Promise<void> {
    if (!acceptedFiles.length) return;
    const file = acceptedFiles[0];
    if (!file) return;
    
    // Check file size (1MB = 1,048,576 bytes)
    const MAX_FILE_SIZE = 1048576;
    if (file.size > MAX_FILE_SIZE) {
      setError(`File size exceeds 1MB limit. File size: ${(file.size / 1024 / 1024).toFixed(2)}MB`);
      return;
    }
    
    setUploading(true);
    setError(null);

    try {
      const { url, digest: fileDigest } = await pinImageFile(file);
      // The digest is of the bytes just uploaded. Marking the URL as hashed
      // keeps the "image from URL" effect below from downloading the file
      // again to hash it a second time — a fresh pin is often not on the
      // gateway yet, and that failed download used to clear the preview and
      // report "Failed to load image" for an upload that had succeeded.
      lastComputedUrlRef.current = url;
      setDigest(fileDigest);
      setImageUrl(url);
      setFilePath(url);
      onImageUpload(url, fileDigest);
    } catch (err) {
      console.error("Image upload error:", err);
      // pinImageFile's messages are written for the user (expired session,
      // rate limit, size or type rejected by the route).
      setError(err instanceof Error && err.message ? err.message : "Failed to upload image.");
    } finally {
      setUploading(false);
    }
  }

  // Wrap the async drop handler in a synchronous function
  const onDrop = (acceptedFiles: File[]): void => {
    void handleDropAsync(acceptedFiles);
  };

  const { getRootProps, getInputProps } = useDropzone({
    onDrop,
    accept: { "image/*": [] },
    multiple: false,
    maxSize: 1048576, // 1MB in bytes
    onDropRejected: (fileRejections) => {
      const rejection = fileRejections[0];
      if (rejection?.errors?.[0]?.code === "file-too-large") {
        setError("File size exceeds 1MB limit. Please choose a smaller image.");
      } else if (rejection?.errors?.[0]?.code === "file-invalid-type") {
        setError("Invalid file type. Please upload an image file.");
      } else {
        setError("File upload rejected. Please try again.");
      }
    },
  });

  // Compute image digest for manually entered URLs.
  //
  // A download is only valid while the field still holds its URL: a slow one
  // for a URL the user has since replaced (typed over, cleared, or superseded
  // by a dropped file) must not report its digest or clear the preview. Each
  // change of URL starts a new run and every older run checks `stale()` after
  // each await. A re-render with the same URL (the wallet card passes an
  // inline callback) leaves the download in flight rather than restarting it.
  useEffect(() => {
    if (filePath === hashingUrlRef.current) return;
    hashRunRef.current += 1;
    hashingUrlRef.current = "";
    if (filePath && filePath.startsWith("http") && filePath !== lastComputedUrlRef.current) {
      const run = hashRunRef.current;
      const stale = () => hashRunRef.current !== run;
      hashingUrlRef.current = filePath;
      void (async () => {
        try {
          const response = await fetch(filePath);
          if (stale()) return;
          if (!response.ok) throw new Error("Image fetch failed");
          
          // Check Content-Length header if available
          const contentLength = response.headers.get("content-length");
          const MAX_FILE_SIZE = 1048576; // 1MB
          if (contentLength && parseInt(contentLength) > MAX_FILE_SIZE) {
            setError(`Image size exceeds 1MB limit. Image size: ${(parseInt(contentLength) / 1024 / 1024).toFixed(2)}MB`);
            setFilePath("");
            setImageUrl(null);
            return;
          }
          
          const arrayBuffer = await response.arrayBuffer();
          if (stale()) return;
          
          // Check actual file size
          if (arrayBuffer.byteLength > MAX_FILE_SIZE) {
            setError(`Image size exceeds 1MB limit. Image size: ${(arrayBuffer.byteLength / 1024 / 1024).toFixed(2)}MB`);
            setFilePath("");
            setImageUrl(null);
            return;
          }
          
          const hashBuffer = await crypto.subtle.digest("SHA-256", arrayBuffer);
          const hashArray = Array.from(new Uint8Array(hashBuffer));
          const urlDigest = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
          if (stale()) return;
          setDigest(urlDigest);
          setError(null);
          lastComputedUrlRef.current = filePath;
          onImageUpload(filePath, urlDigest);
        } catch (err) {
          if (stale()) return;
          console.error("Failed to generate digest from URL:", err);
          setError("Failed to load image from URL. Please check the URL and try again.");
          setFilePath("");
          setImageUrl(null);
        } finally {
          if (!stale()) hashingUrlRef.current = "";
        }
      })();
    }
  }, [filePath, onImageUpload]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4">
        {imageUrl && (
          <div className="relative aspect-square w-32">
            <Image
              src={imageUrl}
              alt="Uploaded Preview"
              fill
              className="rounded-md object-cover object-center"
            />
            <button
              onClick={() => {
                setImageUrl(null);
                setFilePath("");
                lastComputedUrlRef.current = "";
                setDigest("");
              }}
              className="absolute right-1 top-1 rounded-full p-1 shadow-md transition"
            >
              <X size={16} />
            </button>
          </div>
        )}
        <div
          {...getRootProps()}
          className={`w-full cursor-pointer rounded-lg border-2 border-dashed p-6 text-center transition ${
            uploading ? "border-gray-500" : "border-gray-300 hover:border-gray-500"
          }`}
        >
          <input {...getInputProps()} disabled={uploading} />
          <p className="text-gray-500">
            {uploading ? "Uploading..." : "Drag & Drop an image here, or click to select"}
          </p>
        </div>
      </div>
      <Input
        type="url"
        aria-label="Image URL"
        className="w-full rounded-md border border-gray-300 p-2"
        placeholder="Enter your own image URL..."
        value={filePath}
        onChange={(e) => {
          const url = e.target.value.trim();
          if (url !== filePath) {
            setDigest("");
            lastComputedUrlRef.current = "";
          }
          setFilePath(url);
          setImageUrl(url);
        }}
      />
      {error && <p className="mt-2 text-red-500">{error}</p>}
      {digest && <p className="mt-2 text-gray-500">SHA-256: {digest}</p>}
    </div>
  );
}