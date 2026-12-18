import { useMemo, useState, useEffect } from "react";
import useMeshWallet from "@/hooks/useMeshWallet";
import { checkSignature, generateNonce } from "@meshsdk/core";
import { getFirstAndLast } from "@/utils/strings";
import { useUserStore } from "@/lib/zustand/user";
import { api } from "@/utils/api";
import { useToast } from "@/hooks/use-toast";
import { Check, X, Copy } from "lucide-react";
import { UserAvatar, UserProfilePopover } from "@/components/common/UserProfile";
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
    return () => { cancelled = true; };
  }, [discordId]);
  return <UserAvatar preview={url} className="h-7 w-7 sm:h-8 sm:w-8" />;
}

export default function ShowSigners({ appWallet }: ShowSignersProps) {
  const { wallet, connected } = useMeshWallet();
  const userAddress = useUserStore((state) => state.userAddress);
  const { toast } = useToast();
  const ctx = api.useUtils();
  const [copiedItems, setCopiedItems] = useState<Set<string>>(new Set());

  const copyToClipboard = async (text: string, itemId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedItems(prev => new Set(prev).add(itemId));
      
      toast({
        title: "Copied to clipboard",
        description: text,
        duration: 3000,
      });
      
      setTimeout(() => {
        setCopiedItems(prev => {
          const newSet = new Set(prev);
          newSet.delete(itemId);
          return newSet;
        });
      }, 2000);
    } catch (err) {
      console.error('Failed to copy text: ', err);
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

  const profiles = api.profile.forWallet.useQuery(
    { activeAddress: userAddress ?? "", walletId: appWallet.id },
    { enabled: !!userAddress && !!appWallet.id, retry: false },
  );
  const sharedProfiles = profiles.isError ? undefined : profiles.data;

  const { data: discordIds, isLoading: isLoadingDiscordIds } =
    api.user.getDiscordIds.useQuery({
      addresses: appWallet.signersAddresses,
    });

  const { data: currentUserDiscordId } = api.user.getUserDiscordId.useQuery(
    {
      address: userAddress ?? "",
    },
    {
      enabled: !!userAddress && userAddress.length > 0,
    }
  );

  const signersList = useMemo(() => {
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
        const r = await fetch("/api/auth/discord/start", { credentials: "include" });
        if (!r.ok) {
          throw new Error("Failed to start Discord auth");
        }
        const data = (await r.json()) as { url?: string };
        if (!data.url) throw new Error("No Discord auth URL");
        window.location.href = data.url;
      } catch (err) {
        console.error("Discord auth start failed:", err instanceof Error ? err.message : err);
      }
    }

    return appWallet.signersAddresses.map((address, index) => {
      const discordId = discordIds?.[address];
      const signerName = appWallet.signersDescriptions[index] && 
        appWallet.signersDescriptions[index].length > 0
          ? appWallet.signersDescriptions[index]
          : `Signer ${index + 1}`;
      const isVerified = appWallet.verified.includes(address);
      const profile = isVerified ? sharedProfiles?.[address] : undefined;
      const avatar = profile && (profile.avatarCid || profile.displayName || profile.bio) ? (
        <UserProfilePopover profile={profile} signerLabel={signerName} address={address} />
      ) : discordId ? (
        <DiscordAvatar key={discordId} discordId={discordId} />
      ) : (
        <UserAvatar className="h-7 w-7 sm:h-8 sm:w-8" />
      );
      const isCurrentUser = userAddress && address === userAddress;

      return (
        <div key={address} className="p-3 sm:p-4 border border-border/30 rounded-lg bg-card">
          {/* Mobile Layout */}
          <div className="flex flex-col gap-3 sm:hidden">
            {/* Header */}
            <div className="flex items-center gap-2">
              {avatar}
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-medium truncate">{signerName}</h3>
                {profile?.displayName && <p dir="auto" className="truncate text-xs text-muted-foreground">{profile.displayName}</p>}
              </div>
              {/* Verification Status */}
              {isVerified ? (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger>
                      <Check className="h-4 w-4 text-green-500 flex-shrink-0" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>Verified</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              ) : (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger>
                      <X className="h-4 w-4 text-red-400 flex-shrink-0" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>Not verified</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <span className="text-sm text-muted-foreground font-mono">
                {getFirstAndLast(address)}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => copyToClipboard(address, `addr-${index}`)}
                className="h-7 w-7 p-0"
              >
                {copiedItems.has(`addr-${index}`) ? (
                  <Check className="w-3.5 h-3.5 text-green-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </Button>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2">
              {!isVerified && isCurrentUser && (
                <Button size="sm" onClick={() => signVerify()} className="h-8 px-3 text-xs flex-1">
                  Verify
                </Button>
              )}
              {!discordId && !isLoadingDiscordIds && isCurrentUser && (
                <Button variant="outline" size="sm" onClick={() => handleConnectDiscord()} className="h-8 px-3 text-xs flex-1">
                  Connect Discord
                </Button>
              )}
            </div>
          </div>

          {/* Desktop Layout */}
          <div className="hidden sm:flex items-center justify-between">
            <div className="flex items-center gap-3 flex-1 min-w-0">
              {/* User Icon */}
              {avatar}
              
              {/* Signer Info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-medium truncate">{signerName}</h3>
                  {/* Verification Status */}
                  {isVerified ? (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger>
                          <Check className="h-4 w-4 text-green-500 flex-shrink-0" />
                        </TooltipTrigger>
                        <TooltipContent>
                          <p>Verified</p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  ) : (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger>
                          <X className="h-4 w-4 text-red-400 flex-shrink-0" />
                        </TooltipTrigger>
                        <TooltipContent>
                          <p>Not verified</p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>
                {profile?.displayName && <p dir="auto" className="truncate text-xs text-muted-foreground">{profile.displayName}</p>}
                <div className="flex items-center gap-2 mt-1">
                  <span className="text-sm text-muted-foreground font-mono">
                    {getFirstAndLast(address)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => copyToClipboard(address, `addr-${index}`)}
                    className="h-7 w-7 p-0"
                  >
                    {copiedItems.has(`addr-${index}`) ? (
                      <Check className="w-3.5 h-3.5 text-green-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </Button>
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 flex-shrink-0">
              {/* Verification Button */}
              {!isVerified && isCurrentUser && (
                <Button size="sm" onClick={() => signVerify()} className="h-8 px-3 text-sm">
                  Verify
                </Button>
              )}

              {/* Connect Discord Button */}
              {!discordId && !isLoadingDiscordIds && isCurrentUser && (
                <Button variant="outline" size="sm" onClick={() => handleConnectDiscord()} className="h-8 px-3 text-sm">
                  Connect Discord
                </Button>
              )}
            </div>
          </div>
        </div>
      );
    });
  }, [
    appWallet,
    sharedProfiles,
    discordIds,
    userAddress,
    connected,
    wallet,
    updateWalletVerifiedList,
    isLoadingDiscordIds,
    currentUserDiscordId,
    copiedItems,
  ]);

  return (
    <div className="space-y-4 sm:space-y-6">
      {signersList}
    </div>
  );
}
