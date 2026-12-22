import { useEffect, useRef, useState, type FormEvent } from "react";
import { Globe, Loader2, LockKeyhole, Pencil, UsersRound } from "lucide-react";

import {
  AvatarDropzone,
  uploadAvatar,
} from "@/components/common/ImgDragAndDrop";
import { UserAvatar, type Profile } from "@/components/common/UserProfile";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import useMyProfile from "@/hooks/useMyProfile";
import { BIO_LIMIT, DISPLAY_NAME_LIMIT } from "@/lib/profile";
import { api } from "@/utils/api";
import { getFirstAndLast } from "@/utils/strings";

export default function ProfileCard({
  activeAddress,
}: {
  activeAddress: string;
}) {
  const { profile, loading, retry } = useMyProfile(activeAddress);
  const [editing, setEditing] = useState(false);
  const shared = profile?.visibility === "ACCEPTED_WALLETS";
  const VisibilityIcon = shared ? UsersRound : LockKeyhole;
  return (
    <Card
      className="min-w-0 p-4 sm:p-6 md:col-span-2"
      aria-label="My profile"
      role="region"
    >
      {!profile ? (
        <div
          className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
          role="status"
        >
          {loading ? (
            "Loading profile…"
          ) : (
            <>
              <span>
                Authorise your wallet to load your profile or try again.
              </span>
              <Button size="sm" variant="outline" onClick={() => void retry()}>
                Retry
              </Button>
            </>
          )}
        </div>
      ) : editing ? (
        <ProfileEditor
          profile={profile}
          activeAddress={activeAddress}
          onClose={() => setEditing(false)}
        />
      ) : (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <UserAvatar
              {...profile}
              className="h-16 w-16 text-xl sm:h-20 sm:w-20 sm:text-2xl"
            />
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h1
                  className="min-w-0 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]"
                  dir="auto"
                >
                  {profile.displayName || "My profile"}
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs font-medium">
                  <VisibilityIcon className="h-3.5 w-3.5" />
                  {shared ? "Accepted wallets" : "Private"}
                </span>
              </div>
              <p className="font-mono text-xs text-muted-foreground">
                {getFirstAndLast(activeAddress, 12, 8)}
              </p>
              {profile.bio ? (
                <p
                  dir="auto"
                  className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]"
                >
                  {profile.bio}
                </p>
              ) : (
                !profile.displayName &&
                !profile.avatarCid && (
                  <p className="text-sm text-muted-foreground">
                    Add a name, photo or bio and choose who can see it.
                  </p>
                )
              )}
            </div>
          </div>
          <Button
            variant="outline"
            onClick={() => setEditing(true)}
            className="gap-2"
          >
            <Pencil className="h-4 w-4" /> Edit profile
          </Button>
        </div>
      )}
    </Card>
  );
}

function ProfileEditor({
  profile,
  activeAddress,
  onClose,
}: {
  profile: Profile;
  activeAddress: string;
  onClose: () => void;
}) {
  // Keep the original snapshot for patching. A name-only edit must never
  // re-enable sharing that the user revoked in another tab.
  const [original] = useState(profile);
  const [displayName, setName] = useState(profile.displayName ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [shared, setShared] = useState(
    profile.visibility === "ACCEPTED_WALLETS",
  );
  const [avatarCid, setAvatarCid] = useState(profile.avatarCid);
  const [photo, setPhoto] = useState<{ file: File; preview: string }>();
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const utils = api.useUtils();
  const save = api.profile.saveMine.useMutation();
  const busy = uploading || save.isPending;
  const visibility = shared ? "ACCEPTED_WALLETS" : "PRIVATE";
  const nameValue = displayName.trim() || null;
  const bioValue = bio.trim() || null;
  const changed =
    !!photo ||
    avatarCid !== original.avatarCid ||
    nameValue !== original.displayName ||
    bioValue !== original.bio ||
    visibility !== original.visibility;

  useEffect(() => () => request.current?.abort(), []);
  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo.preview);
    },
    [photo],
  );

  function removePhoto() {
    setPhoto(undefined);
    setAvatarCid(null);
    setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !changed || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError("");
    let cid = avatarCid;
    let uploadingPhoto = !!photo;
    try {
      if (photo) {
        setUploading(true);
        cid = await uploadAvatar(photo.file, signal);
        uploadingPhoto = false;
        if (signal.aborted) return;
        // A failed profile write can be retried without publishing the file again.
        setAvatarCid(cid);
        setPhoto(undefined);
        setUploading(false);
      }
      const updated = await save.mutateAsync({
        activeAddress,
        ...(nameValue !== original.displayName && { displayName: nameValue }),
        ...(bioValue !== original.bio && { bio: bioValue }),
        ...(cid !== original.avatarCid && { avatarCid: cid }),
        ...(visibility !== original.visibility && { visibility }),
      });
      if (signal.aborted) return;
      utils.profile.getMine.setData({ activeAddress }, updated);
      onClose();
      toast({ title: "Profile saved" });
    } catch {
      if (!signal.aborted)
        setError(
          uploadingPhoto
            ? "Could not upload this photo. Check the file and your wallet connection, then try again."
            : "Could not save your profile. Your changes are still here. Please try again.",
        );
    } finally {
      request.current = null;
      if (!signal.aborted) setUploading(false);
    }
  }

  return (
    <form className="space-y-4 sm:space-y-5" onSubmit={submit}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Edit profile</h1>
          <p className="font-mono text-xs text-muted-foreground">
            {getFirstAndLast(activeAddress, 12, 8)}
          </p>
        </div>
        <Button
          variant="ghost"
          type="button"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          disabled={busy}
          onClick={() => {
            setName("");
            setBio("");
            setShared(false);
            removePhoto();
          }}
        >
          Clear profile
        </Button>
      </div>
      <fieldset
        disabled={busy}
        className="grid min-w-0 gap-5 lg:grid-cols-2 lg:gap-8"
      >
        <div className="min-w-0 space-y-3">
          <p className="text-sm font-medium">Profile photo</p>
          <div className="flex items-center gap-3">
            <UserAvatar
              displayName={displayName}
              avatarCid={avatarCid}
              preview={photo?.preview}
              className="h-16 w-16 text-xl"
            />
            <AvatarDropzone
              disabled={busy}
              onSelect={(file) => {
                setPhoto({ file, preview: URL.createObjectURL(file) });
                setError("");
              }}
            />
          </div>
          {(photo || avatarCid) && (
            <button
              className="text-sm font-medium text-destructive hover:underline"
              type="button"
              onClick={removePhoto}
            >
              Remove photo
            </button>
          )}
          <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
            <Globe className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Saving a photo publishes it on public IPFS, even for private
              profiles. It may stay public after removal or a failed save.
            </p>
          </div>
        </div>
        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="profile-name">Display name</Label>
            <Input
              id="profile-name"
              placeholder="How others know you"
              value={displayName}
              maxLength={DISPLAY_NAME_LIMIT}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="profile-bio">Bio</Label>
              <span className="text-xs tabular-nums text-muted-foreground">
                {bio.length}/{BIO_LIMIT}
              </span>
            </div>
            <Textarea
              id="profile-bio"
              rows={3}
              placeholder="A little about you"
              value={bio}
              maxLength={BIO_LIMIT}
              onChange={(e) => setBio(e.target.value)}
            />
          </div>
        </div>
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-lg border bg-muted/30 p-4 lg:col-span-2">
          <Label htmlFor="profile-sharing" className="col-start-1 row-start-1">
            Share with accepted wallets
          </Label>
          <p
            id="profile-sharing-info"
            className="col-span-2 row-start-2 text-sm text-muted-foreground sm:col-span-1 sm:col-start-1"
          >
            Members of wallets you verify, now or in the future, can see your
            name, photo and bio.
          </p>
          <Switch
            id="profile-sharing"
            checked={shared}
            onCheckedChange={setShared}
            aria-describedby="profile-sharing-info"
            className="col-start-2 row-start-1 shrink-0 sm:row-end-3"
          />
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !changed}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {uploading
            ? "Uploading…"
            : save.isPending
              ? "Saving…"
              : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
