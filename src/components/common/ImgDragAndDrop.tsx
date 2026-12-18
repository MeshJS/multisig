import { useState, useRef, useEffect } from "react";
import { useDropzone } from "react-dropzone";
import { Upload, X } from "lucide-react";
import { isAvatarCid } from "@/lib/profile";
import { Input } from "@/components/ui/input";
import Image from "next/image"; // Using next/image for optimized images

// Define expected types for API responses
interface ImageExistsResponse {
  exists: boolean;
  url?: string;
}

interface UploadResponse {
  url: string;
  cid: string;
}

interface ErrorResponse {
  error: string;
}

interface ImgDragAndDropProps {
  onImageUpload: (url: string, digest: string) => void;
  initialUrl?: string | null;
}

const MAX_IMAGE_BYTES = 1024 * 1024;

async function computeSha256(file: File): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function uploadImage(file: File, shortHash: string, filename: string, signal?: AbortSignal) {
  const formData = new FormData();
  formData.append("file", file, filename);
  formData.append("shortHash", shortHash);
  formData.append("filename", filename);
  const response = await fetch("/api/pinata-storage/image/put", {
    method: "POST",
    body: formData,
    signal,
  });
  if (!response.ok) {
    const errorData = (await response.json()) as ErrorResponse;
    throw new Error(errorData.error || "Upload failed");
  }
  return (await response.json()) as UploadResponse;
}

const photoTypes = { "image/png": [], "image/jpeg": [], "image/webp": [] };

// Profile photos stay local until Save. Never reuse a short-hash lookup
// as proof of a photo's identity, or publish the user's original filename.
export async function uploadAvatar(file: File, signal: AbortSignal) {
  if (!Object.hasOwn(photoTypes, file.type) || file.size > MAX_IMAGE_BYTES) {
    throw new Error("Invalid photo");
  }
  const image = await createImageBitmap(file);
  image.close();
  const digest = await computeSha256(file);
  const result = await uploadImage(file, digest.slice(-10), `avatar.${file.type.slice(6)}`, signal);
  if (!isAvatarCid(result.cid)) throw new Error("Invalid photo CID");
  return result.cid;
}

export function AvatarDropzone({ disabled, onSelect }: {
  disabled: boolean;
  onSelect: (file: File) => void;
}) {
  const { getRootProps, getInputProps, isDragActive, fileRejections } = useDropzone({
    accept: photoTypes,
    multiple: false,
    maxSize: MAX_IMAGE_BYTES,
    disabled,
    onDropAccepted: ([file]) => { if (file) onSelect(file); },
  });
  return (
    <div className="min-w-0 flex-1">
      <div
        {...getRootProps({ role: "button", "aria-label": "Choose profile photo" })}
        className={`flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-3 text-center text-sm focus-visible:ring-2 focus-visible:ring-ring ${isDragActive ? "bg-accent" : "hover:bg-muted/60"}`}
      >
        <input {...getInputProps({ "aria-label": "Profile photo" })} />
        <span className="inline-flex items-center gap-2 font-medium">
          <Upload className="h-4 w-4" /> Choose or drop a photo
        </span>
        <span className="text-xs text-muted-foreground">PNG, JPEG or WebP up to 1 MB</span>
      </div>
      {fileRejections.length > 0 && (
        <p role="alert" className="mt-1 text-sm text-destructive">
          Choose one PNG, JPEG or WebP file up to 1 MB.
        </p>
      )}
    </div>
  );
}

export default function ImgDragAndDrop({ onImageUpload, initialUrl }: ImgDragAndDropProps) {
  const [uploading, setUploading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(initialUrl ?? null);
  const [filePath, setFilePath] = useState<string>(initialUrl ?? "");
  const [digest, setDigest] = useState<string>("");
  const lastComputedUrlRef = useRef<string>("");

  // Update state when initialUrl changes
  useEffect(() => {
    if (initialUrl) {
      setImageUrl(initialUrl);
      setFilePath(initialUrl);
    }
  }, [initialUrl]);

  async function checkImageExists(shortHash: string): Promise<string | null> {
    try {
      const response = await fetch(`/api/pinata-storage/image/exists?shortHash=${shortHash}`, {
        method: "GET",
      });
      if (response.ok) {
        // Type the parsed JSON response
        const data = (await response.json()) as ImageExistsResponse;
        if (data.exists && data.url) {
          return data.url;
        }
      }
    } catch (err) {
      console.error("Error checking image existence:", err);
    }
    return null;
  }

  async function handleDropAsync(acceptedFiles: File[]): Promise<void> {
    if (!acceptedFiles.length) return;
    const file = acceptedFiles[0];
    if (!file) return;
    
    // Check file size (1MB = 1,048,576 bytes)
    if (file.size > MAX_IMAGE_BYTES) {
      setError(`File size exceeds 1MB limit. File size: ${(file.size / 1024 / 1024).toFixed(2)}MB`);
      return;
    }
    
    setUploading(true);
    setError(null);

    try {
      const fileDigest = await computeSha256(file);
      setDigest(fileDigest);
      const shortHash = fileDigest.slice(-10);

      const existingUrl = await checkImageExists(shortHash);
      if (existingUrl) {
        setImageUrl(existingUrl);
        setFilePath(existingUrl);
        onImageUpload(existingUrl, fileDigest);
        setUploading(false);
        return;
      }

      const uploadRes = await uploadImage(file, shortHash, file.name);
      setImageUrl(uploadRes.url);
      setFilePath(uploadRes.url);
      onImageUpload(uploadRes.url, fileDigest);
    } catch (err) {
      console.error("Image upload error:", err);
      setError("Failed to upload image.");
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
    maxSize: MAX_IMAGE_BYTES,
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

  // Compute image digest for manually entered URLs
  useEffect(() => {
    if (filePath && filePath.startsWith("http") && filePath !== lastComputedUrlRef.current) {
      void (async () => {
        try {
          const response = await fetch(filePath);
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
          setDigest(urlDigest);
          setError(null);
          lastComputedUrlRef.current = filePath;
          onImageUpload(filePath, urlDigest);
        } catch (err) {
          console.error("Failed to generate digest from URL:", err);
          setError("Failed to load image from URL. Please check the URL and try again.");
          setFilePath("");
          setImageUrl(null);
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
