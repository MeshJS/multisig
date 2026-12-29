import Image from "next/image";
import { useState } from "react";
import { UserRound } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ipfsGatewayUrl } from "@/lib/ipfs";
import { isAvatarCid } from "@/lib/profile";
import { cn } from "@/lib/utils";
import type { RouterOutputs } from "@/utils/api";

export type Profile = RouterOutputs["profile"]["getMine"];
type Identity = Pick<Profile, "displayName" | "bio" | "avatarCid">;

function initials(name: string) {
  const words = name.trim().split(/\s+/);
  const first = Array.from(words[0] ?? "")[0] ?? "";
  const last =
    words.length > 1 ? (Array.from(words.at(-1) ?? "")[0] ?? "") : "";
  return (first + last).toUpperCase();
}

export function UserAvatar({
  displayName,
  avatarCid,
  preview,
  className,
}: Partial<Pick<Identity, "displayName" | "avatarCid">> & {
  preview?: string;
  className?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const src =
    preview ??
    (avatarCid && isAvatarCid(avatarCid)
      ? ipfsGatewayUrl(avatarCid)
      : undefined);
  const letters = displayName && initials(displayName);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sky-100 text-sm font-semibold text-sky-900 dark:bg-sky-900 dark:text-sky-100",
        className,
      )}
    >
      {src && failed !== src ? (
        <Image
          key={src}
          alt=""
          src={src}
          unoptimized
          fill
          referrerPolicy="no-referrer"
          className="object-cover"
          onError={() => setFailed(src)}
        />
      ) : (
        letters || <UserRound className="h-1/2 w-1/2" />
      )}
    </span>
  );
}

// The account menu is already a popup. Signer avatars open the same identity
// summary in a focus-managed dialog with room for the complete address.
export function UserProfilePopover({
  profile,
  address,
  signerLabel,
}: {
  profile: Identity;
  address: string;
  signerLabel?: string;
}) {
  const name = profile.displayName || signerLabel || "My profile";
  const summary = (
    <div className="flex min-w-0 items-center gap-3">
      <UserAvatar
        {...profile}
        className={signerLabel ? "h-12 w-12 text-base" : undefined}
      />
      <div className="min-w-0">
        <p
          dir="auto"
          className="break-words text-sm font-semibold [overflow-wrap:anywhere]"
        >
          {name}
        </p>
        {signerLabel ? (
          <p className="break-words text-xs text-muted-foreground">
            Shared with this wallet
          </p>
        ) : (
          <p className="font-mono text-xs text-muted-foreground">
            {address.slice(0, 10)}…{address.slice(-6)}
          </p>
        )}
      </div>
    </div>
  );
  if (!signerLabel)
    return <div className="w-56 max-w-full px-2 py-2">{summary}</div>;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`View profile for ${signerLabel}`}
          className="shrink-0 rounded-full ring-offset-background hover:ring-2 hover:ring-primary/40 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <UserAvatar {...profile} className="h-7 w-7 text-xs sm:h-8 sm:w-8" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogTitle className="sr-only">Profile for {signerLabel}</DialogTitle>
        <div className="min-w-0 pr-4">{summary}</div>
        {profile.bio && (
          <p
            dir="auto"
            className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]"
          >
            {profile.bio}
          </p>
        )}
        <DialogDescription className="break-all rounded-md bg-muted p-3 font-mono text-xs">
          {address}
        </DialogDescription>
      </DialogContent>
    </Dialog>
  );
}
