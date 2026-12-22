import { useState, useEffect } from "react";
import useMeshWallet from "@/hooks/useMeshWallet";
import { checkSignature, generateNonce } from "@meshsdk/core";
import { getFirstAndLast } from "@/utils/strings";
import { useUserStore } from "@/lib/zustand/user";
import { api } from "@/utils/api";
import { useToast } from "@/hooks/use-toast";
import { Check, X, Copy, UserRoundPlus, BookUser } from "lucide-react";
import { ContactDialog } from "@/components/pages/contacts/ContactDialog";
import useWalletProfiles from "@/hooks/useWalletProfiles";
import { canSaveSigner } from "@/lib/signerContact";
import {
  UserAvatar,
  UserProfilePopover,
} from "@/components/common/UserProfile";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { type Wallet } from "@/types/wallet";
import getDiscordAvatar from "@/lib/discord/getDiscordAvatar";

interface ShowSignersProps {
  appWallet: Wallet;
}

function DiscordAvatar({ discordId }: { discordId: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void getDiscordAvatar(discordId).then((src) => {
      if (!cancelled) setUrl(src);
    });
    return () => {
      cancelled = true;
    };
  }, [discordId]);
  return <UserAvatar preview={url} className="h-7 w-7 sm:h-8 sm:w-8" />;
}

export default function ShowSigners({ appWallet }: ShowSignersProps) {
  const userAddress = useUserStore((state) => state.userAddress);
  return (
    <SignerList
      key={appWallet.id + ":" + userAddress}
      appWallet={appWallet}
      userAddress={userAddress}
    />
  );
}

function SignerList({
  appWallet,
  userAddress,
}: ShowSignersProps & { userAddress?: string }) {
  const { wallet, connected } = useMeshWallet();
  const [selected, setSelected] = useState<string>();
  const close = () => setSelected(undefined);
  const { toast } = useToast();
  const ctx = api.useUtils();
  const [copiedItems, setCopiedItems] = useState<Set<string>>(new Set());

  const copyToClipboard = async (text: string, itemId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedItems((prev) => new Set(prev).add(itemId));

      toast({
        title: "Copied to clipboard",
        description: text,
        duration: 3000,
      });

      setTimeout(() => {
        setCopiedItems((prev) => {
          const newSet = new Set(prev);
          newSet.delete(itemId);
          return newSet;
        });
      }, 2000);
    } catch (err) {
      console.error("Failed to copy text: ", err);
      toast({
        title: "Copy failed",
        description: "Failed to copy to clipboard",
        variant: "destructive",
        duration: 3000,
      });
    }
  };

  const { mutate: updateWalletVerifiedList } =
    api.wallet.updateWalletVerifiedList.useMutation({
      onSuccess: async (updated) => {
        // The connected account can change while verification is in flight.
        if (userAddress && !updated.verified.includes(userAddress)) {
          toast({
            title: "Verification not recorded",
            description:
              "Your signed-in session is for a different address than the connected wallet. Re-authorize with the connected wallet and try again.",
            variant: "destructive",
            duration: 8000,
          });
        } else {
          toast({
            title: "Wallet verified",
            description: "You have successfully verified this wallet",
            duration: 5000,
          });
        }
        void ctx.wallet.getWallet.invalidate({
          address: userAddress,
          walletId: appWallet.id,
        });
      },
      onError: (e) => {
        console.error(e);
        toast({
          title: "Verification failed",
          description: e.message,
          variant: "destructive",
          duration: 6000,
        });
      },
    });

  const sharedProfiles = useWalletProfiles(appWallet);
  const session = api.auth.getWalletSession.useQuery(
    { address: userAddress ?? "" },
    { enabled: !!userAddress, staleTime: 30_000, retry: false },
  );
  const authorized =
    !!userAddress && !!session.data?.authorized && !session.isError;
  const personal = api.personalContact.list.useQuery(
    { activeAddress: userAddress ?? "" },
    { enabled: authorized, retry: false },
  );
  const contacts = new Map(
    (authorized && !personal.isError ? personal.data : undefined)?.map(
      (item) => [item.address, item],
    ),
  );
  const existing = selected ? contacts.get(selected) : undefined;
  const selectedIndex = selected
    ? appWallet.signersAddresses.indexOf(selected)
    : -1;
  const suggestedName = (address: string, index: number) =>
    (
      sharedProfiles?.[address]?.displayName?.trim() ||
      appWallet.signersDescriptions[index]?.trim() ||
      `Signer ${index + 1}`
    ).slice(0, 128);

  const { data: discordIds, isLoading: isLoadingDiscordIds } =
    api.user.getDiscordIds.useQuery({
      addresses: appWallet.signersAddresses,
    });

  async function signVerify() {
    if (!userAddress) throw new Error("User address not found");
    if (!connected) throw new Error("Wallet not connected");
    if (!wallet) throw new Error("Wallet not connected");

    const userRewardAddress = (await wallet.getRewardAddresses())[0];
    const nonce = generateNonce("Verify this wallet: ");
    const signature = await wallet.signData(nonce, userRewardAddress);
    const result = await checkSignature(nonce, signature);

    if (result) {
      updateWalletVerifiedList({
        walletId: appWallet.id,
        activeAddress: userAddress,
        verified: [userAddress],
      });
    }
  }

  async function handleConnectDiscord() {
    try {
      const r = await fetch("/api/auth/discord/start", {
        credentials: "include",
      });
      if (!r.ok) {
        throw new Error("Failed to start Discord auth");
      }
      const data = (await r.json()) as { url?: string };
      if (!data.url) throw new Error("No Discord auth URL");
      window.location.href = data.url;
    } catch (err) {
      console.error(
        "Discord auth start failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {authorized && personal.isError && (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
          Could not load My Contacts.
          <Button
            variant="outline"
            size="sm"
            onClick={() => void personal.refetch()}
          >
            Retry
          </Button>
        </div>
      )}
      {appWallet.signersAddresses.map((address, index) => {
        const role =
          appWallet.signersDescriptions[index]?.trim() || `Signer ${index + 1}`;
        const discordId = discordIds?.[address];
        const profile = sharedProfiles?.[address];
        const isVerified = appWallet.verified.includes(address);
        const isCurrentUser = !!userAddress && address === userAddress;
        const canSave =
          authorized &&
          personal.data &&
          !personal.isError &&
          canSaveSigner(
            address,
            userAddress,
            isVerified,
            appWallet.rawImportBodies,
          );
        const saved = contacts.has(address);
        const ContactIcon = saved ? BookUser : UserRoundPlus;
        const status = isVerified ? "Verified" : "Not verified";
        const copyKey = "addr-" + index;
        return (
          <div
            key={index + ":" + address}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-border/30 bg-card p-3 sm:p-4"
          >
            <div className="flex min-w-0 flex-[1_1_15rem] items-center gap-3">
              {profile ? (
                <UserProfilePopover
                  profile={profile}
                  signerLabel={role}
                  address={address}
                />
              ) : discordId ? (
                <DiscordAvatar discordId={discordId} />
              ) : (
                <UserAvatar className="h-7 w-7 sm:h-8 sm:w-8" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h3
                    className="truncate text-sm font-medium sm:text-base"
                    title={role}
                  >
                    {role}
                  </h3>
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger aria-label={status}>
                        {isVerified ? (
                          <Check className="h-4 w-4 text-green-500" />
                        ) : (
                          <X className="h-4 w-4 text-red-400" />
                        )}
                      </TooltipTrigger>
                      <TooltipContent>{status}</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
                {profile?.displayName && (
                  <p
                    dir="auto"
                    className="truncate text-xs text-muted-foreground"
                  >
                    {profile.displayName}
                  </p>
                )}
                <div className="flex items-center gap-1">
                  <span
                    className="truncate font-mono text-xs text-muted-foreground"
                    title={address}
                  >
                    {address
                      ? getFirstAndLast(address, 10, 6)
                      : "Unresolved signer"}
                  </span>
                  {address && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 shrink-0 p-0"
                      aria-label={"Copy signer identifier for " + role}
                      onClick={() => void copyToClipboard(address, copyKey)}
                    >
                      {copiedItems.has(copyKey) ? (
                        <Check className="h-3.5 w-3.5 text-green-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  )}
                </div>
              </div>
            </div>
            <div className="flex max-w-full flex-wrap items-center gap-2">
              {!isVerified && isCurrentUser && (
                <Button size="sm" onClick={() => void signVerify()}>
                  Verify
                </Button>
              )}
              {!discordId && !isLoadingDiscordIds && isCurrentUser && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleConnectDiscord()}
                >
                  Connect Discord
                </Button>
              )}
              {canSave && (
                <Button
                  variant="outline"
                  className="gap-2"
                  size="sm"
                  onClick={() => setSelected(address)}
                >
                  <ContactIcon className="h-4 w-4" />
                  {saved ? "View in My Contacts" : "Save to My Contacts"}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {authorized &&
        selected &&
        selectedIndex >= 0 &&
        personal.data &&
        !personal.isError &&
        canSaveSigner(
          selected,
          userAddress,
          appWallet.verified.includes(selected),
          appWallet.rawImportBodies,
        ) && (
          <ContactDialog
            key={existing?.id ?? selected}
            activeAddress={userAddress}
            action={
              existing ? { mode: "edit", contact: existing } : { mode: "add" }
            }
            signer={{
              address: selected,
              name: suggestedName(selected, selectedIndex),
            }}
            wallets={[]}
            onClose={close}
            onSaved={close}
          />
        )}
    </div>
  );
}
