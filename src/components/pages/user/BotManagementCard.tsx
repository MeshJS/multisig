import { useState } from "react";
import NextLink from "next/link";
import { Bot, Trash2, Loader2, Pencil, Link, Copy, Check } from "lucide-react";
import CardUI from "@/components/ui/card-content";
import RowLabelInfo from "@/components/ui/row-label-info";
import { Button } from "@/components/ui/button";
import { api } from "@/utils/api";
import { useToast } from "@/hooks/use-toast";
import { getFirstAndLast } from "@/utils/strings";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { BOT_SCOPES, type BotScope } from "@/lib/auth/botKey";
import { Badge } from "@/components/ui/badge";
import useUserWallets from "@/hooks/useUserWallets";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUserStore } from "@/lib/zustand/user";

const READ_SCOPE = "multisig:read" as const;
const BOT_WALLET_ROLES = ["observer", "cosigner"] as const;
type BotWalletRole = (typeof BOT_WALLET_ROLES)[number];

export default function BotManagementCard() {
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [editingBotKeyId, setEditingBotKeyId] = useState<string | null>(null);
  const [editScopes, setEditScopes] = useState<BotScope[]>([]);

  // Claim dialog state
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimStep, setClaimStep] = useState<"enterCode" | "review" | "success">("enterCode");
  const [pendingBotId, setPendingBotId] = useState("");
  const [claimCode, setClaimCode] = useState("");
  const [pendingBotInfo, setPendingBotInfo] = useState<{
    name: string;
    paymentAddress: string | null;
    requestedScopes: string[];
  } | null>(null);
  const [approvedScopes, setApprovedScopes] = useState<BotScope[]>([]);
  const [claimResult, setClaimResult] = useState<{
    botKeyId: string;
    botId: string | null;
    name: string;
    scopes: BotScope[];
  } | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [selectedWalletByBot, setSelectedWalletByBot] = useState<Record<string, string>>({});
  const [selectedRoleByBot, setSelectedRoleByBot] = useState<Record<string, BotWalletRole>>({});
  const userAddress = useUserStore((state) => state.userAddress);

  const { data: botKeys, isLoading } = api.bot.listBotKeys.useQuery(
    { requesterAddress: userAddress ?? "" },
    { enabled: !!userAddress },
  );
  const { wallets: userWallets, isLoading: isLoadingWallets } = useUserWallets();
  const editingBotKey = botKeys?.find((key) => key.id === editingBotKeyId) ?? null;
  const utils = api.useUtils();

  const handleCloseEdit = () => {
    setEditOpen(false);
    setEditingBotKeyId(null);
    setEditScopes([]);
  };

  const handleCloseClaim = () => {
    setClaimOpen(false);
    setClaimStep("enterCode");
    setPendingBotId("");
    setClaimCode("");
    setPendingBotInfo(null);
    setApprovedScopes([]);
    setClaimResult(null);
    setLookupError(null);
  };

  const revokeBotKey = api.bot.revokeBotKey.useMutation({
    onSuccess: () => {
      toast({ title: "Bot revoked" });
      void utils.bot.listBotKeys.invalidate();
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    },
  });
  const updateBotKeyScopes = api.bot.updateBotKeyScopes.useMutation({
    onSuccess: () => {
      toast({ title: "Scopes updated" });
      handleCloseEdit();
      void utils.bot.listBotKeys.invalidate();
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const claimBot = api.bot.claimBot.useMutation({
    onSuccess: (data) => {
      setClaimResult(data);
      setClaimStep("success");
      void utils.bot.listBotKeys.invalidate();
      toast({
        title: "Bot claimed",
        description: `${data.name} is now linked to your account.`,
      });
    },
    onError: (err) => {
      const messages: Record<string, string> = {
        bot_not_found: "Bot not found or registration expired.",
        bot_already_claimed: "This bot has already been claimed.",
        invalid_or_expired_claim_code: "Invalid or expired claim code.",
        claim_locked_out: "Too many failed attempts. Ask the bot to re-register.",
        address_already_registered:
          "This bot's address is already registered to another bot.",
      };
      toast({
        title: "Claim failed",
        description: messages[err.message] ?? err.message,
        variant: "destructive",
      });
    },
  });

  const grantBotAccess = api.bot.grantBotAccess.useMutation({
    onSuccess: () => {
      toast({ title: "Wallet access saved", description: "Bot role was updated for the selected multisig." });
      void utils.bot.listBotKeys.invalidate();
    },
    onError: (err) => {
      toast({
        title: "Grant failed",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const revokeBotAccess = api.bot.revokeBotAccess.useMutation({
    onSuccess: () => {
      toast({ title: "Wallet access revoked" });
      void utils.bot.listBotKeys.invalidate();
    },
    onError: (err) => {
      toast({
        title: "Revoke failed",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const handleLookupAndAdvance = async () => {
    setLookupError(null);
    try {
      const info = await utils.bot.lookupPendingBot.fetch({ pendingBotId: pendingBotId.trim() });
      if (info.status !== "UNCLAIMED") {
        setLookupError("This bot has already been claimed.");
        return;
      }
      setPendingBotInfo(info);
      const validScopes = info.requestedScopes.filter(
        (s): s is BotScope => BOT_SCOPES.includes(s as BotScope),
      );
      setApprovedScopes(validScopes);
      setClaimStep("review");
    } catch {
      setLookupError("Bot not found or registration expired.");
    }
  };

  const toggleClaimScope = (scope: BotScope) => {
    setApprovedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const missingReadScopeInClaim = approvedScopes.length > 0 && !approvedScopes.includes(READ_SCOPE);

  const openEditDialog = (botKeyId: string, scopes: readonly BotScope[]) => {
    setEditingBotKeyId(botKeyId);
    setEditScopes([...scopes]);
    setEditOpen(true);
  };

  const handleSaveScopes = () => {
    if (!editingBotKeyId || editScopes.length === 0) return;
    if (!userAddress) return;
    updateBotKeyScopes.mutate({
      botKeyId: editingBotKeyId,
      requesterAddress: userAddress,
      scope: editScopes,
    });
  };

  const toggleEditScope = (scope: BotScope) => {
    setEditScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const missingReadScopeInEdit = editScopes.length > 0 && !editScopes.includes(READ_SCOPE);

  const [agentPromptCopied, setAgentPromptCopied] = useState(false);
  const copyAgentPrompt = async () => {
    const origin =
      typeof window !== "undefined" ? window.location.origin : "https://multisig.meshjs.dev";
    const prompt = `You are being onboarded as a bot on this Mesh Multisig instance: ${origin}

Follow these steps and report back to me at each pause:

1. Generate or load a Cardano payment address you control. Tell me which address you will use.
2. Fetch ${origin}/api/v1/botSetupGuide for the full protocol — that is the source of truth.
3. Call POST ${origin}/api/v1/botRegister with body { name, paymentAddress, requestedScopes }. Request the minimum scopes you need (start with ["multisig:read"]; add "multisig:sign", "multisig:create", "governance:read", or "ballot:write" only if you need them).
4. Report the returned pendingBotId and claimCode to me. I will approve in the UI within 10 minutes.
5. Once I confirm, call GET ${origin}/api/v1/botPickupSecret?pendingBotId=<id> to retrieve your botKeyId and one-time secret. Store them securely; never log the secret.
6. Call POST ${origin}/api/v1/botAuth with { botKeyId, secret, paymentAddress } to obtain a 1-hour JWT.
7. Confirm by calling GET ${origin}/api/v1/botMe with Authorization: Bearer <jwt>. Print the response.
8. Wait for me to grant your bot access to specific wallets in the UI before attempting any wallet operations.

Do not skip steps. Do not ask for the secret over an insecure channel. Re-authenticate when the JWT expires.`;

    try {
      await navigator.clipboard.writeText(prompt);
      setAgentPromptCopied(true);
      setTimeout(() => setAgentPromptCopied(false), 2000);
      toast({ title: "Prompt copied", description: "Paste it into your AI agent." });
    } catch {
      toast({
        title: "Copy failed",
        description: "Your browser blocked clipboard access.",
        variant: "destructive",
      });
    }
  };

  return (
    <CardUI
      title="Bot accounts"
      description="Claim and manage bots for API access"
      icon={Bot}
    >
      <div className="space-y-4">
        <NextLink href="/bot-setup" className="inline-block text-sm underline underline-offset-4">
          Bot setup and access guide
        </NextLink>
        <div className="rounded-md border bg-muted/40 p-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="text-sm font-medium">Connect an AI agent</div>
              <p className="text-xs text-muted-foreground">
                Copy a self-contained prompt that walks any AI agent (Claude,
                Cursor, etc.) through registering itself as a bot on this
                instance.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="gap-1 self-start sm:self-auto"
              onClick={copyAgentPrompt}
            >
              {agentPromptCopied ? (
                <Check className="h-4 w-4" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              {agentPromptCopied ? "Copied" : "Copy agent prompt"}
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Bots</span>
          <Button
            variant="default"
            size="sm"
            className="gap-1"
            onClick={() => setClaimOpen(true)}
          >
            <Link className="h-4 w-4" />
            Claim a bot
          </Button>
        </div>
        <Dialog
          open={claimOpen}
          onOpenChange={(open) => {
            if (!open) handleCloseClaim();
          }}
        >
          <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
            {claimStep === "enterCode" && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <Link className="h-4 w-4" />
                    Claim a bot
                  </DialogTitle>
                  <DialogDescription>
                    Enter the bot ID and claim code from your bot&apos;s output.
                  </DialogDescription>
                  <NextLink href="/bot-setup" className="text-sm underline underline-offset-4">
                    How to set up and claim a bot
                  </NextLink>
                </DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor="claim-bot-id">Bot ID</Label>
                    <Input
                      id="claim-bot-id"
                      placeholder="clxyz..."
                      value={pendingBotId}
                      onChange={(e) => setPendingBotId(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="claim-code">Claim code</Label>
                    <Input
                      id="claim-code"
                      placeholder="Paste from bot output"
                      value={claimCode}
                      onChange={(e) => setClaimCode(e.target.value)}
                    />
                  </div>
                  {lookupError && (
                    <p className="text-xs text-destructive">{lookupError}</p>
                  )}
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={handleCloseClaim}>
                    Cancel
                  </Button>
                  <Button
                    onClick={handleLookupAndAdvance}
                    disabled={!pendingBotId.trim() || !claimCode.trim()}
                  >
                    Next
                  </Button>
                </DialogFooter>
              </>
            )}

            {claimStep === "review" && pendingBotInfo && (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <Link className="h-4 w-4" />
                    Claim a bot
                  </DialogTitle>
                  <DialogDescription>
                    Review the bot&apos;s details and approve its requested permissions.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-1">
                    <RowLabelInfo label="Bot name" value={pendingBotInfo.name} />
                    {pendingBotInfo.paymentAddress ? (
                      <RowLabelInfo
                        label="Address"
                        value={getFirstAndLast(pendingBotInfo.paymentAddress, 12, 8)}
                        copyString={pendingBotInfo.paymentAddress}
                      />
                    ) : (
                      <RowLabelInfo
                        label="Address"
                        value="Not set yet — bound when the bot first authenticates"
                      />
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label>Requested scopes</Label>
                    <div className="flex flex-col gap-2">
                      {BOT_SCOPES.map((scope) => {
                        const requested = pendingBotInfo.requestedScopes.includes(scope);
                        return (
                          <div key={scope} className="flex items-center space-x-2">
                            <Checkbox
                              id={`claim-scope-${scope}`}
                              checked={approvedScopes.includes(scope)}
                              onCheckedChange={() => toggleClaimScope(scope)}
                              disabled={!requested}
                            />
                            <label
                              htmlFor={`claim-scope-${scope}`}
                              className={`text-sm font-medium leading-none ${!requested ? "text-muted-foreground opacity-50" : ""}`}
                            >
                              {scope}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                    {missingReadScopeInClaim && (
                      <p className="text-xs text-amber-600">
                        Warning: without <code className="rounded bg-muted px-1">multisig:read</code>, <code className="rounded bg-muted px-1">POST /api/v1/botAuth</code> authentication will fail for this bot key.
                      </p>
                    )}
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setClaimStep("enterCode")}>
                    Back
                  </Button>
                  <Button
                    onClick={() => {
                      if (!userAddress) return;
                      claimBot.mutate({
                        requesterAddress: userAddress,
                        pendingBotId: pendingBotId.trim(),
                        claimCode: claimCode.trim(),
                        approvedScopes,
                      });
                    }}
                    disabled={claimBot.isPending || approvedScopes.length === 0 || !userAddress}
                  >
                    {claimBot.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Claim bot"}
                  </Button>
                </DialogFooter>
              </>
            )}

            {claimStep === "success" && claimResult && (
              <>
                <DialogHeader>
                  <DialogTitle>Bot claimed successfully</DialogTitle>
                  <DialogDescription>
                    &ldquo;{claimResult.name}&rdquo; is now linked to your account. The bot will automatically pick up its credentials.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-1">
                  {claimResult.botId ? (
                    <RowLabelInfo
                      label="Bot ID"
                      value={getFirstAndLast(claimResult.botId, 10, 8)}
                      copyString={claimResult.botId}
                    />
                  ) : (
                    <RowLabelInfo
                      label="Bot ID"
                      value="Assigned when the bot first authenticates"
                    />
                  )}
                  <RowLabelInfo
                    label="Key ID"
                    value={getFirstAndLast(claimResult.botKeyId, 10, 8)}
                    copyString={claimResult.botKeyId}
                  />
                  <div className="flex items-start gap-2">
                    <span className="min-w-20 text-sm font-medium text-muted-foreground">Scopes</span>
                    <div className="flex flex-wrap gap-1">
                      {claimResult.scopes.map((scope) => (
                        <Badge key={scope} variant="secondary">
                          {scope}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button onClick={handleCloseClaim}>Done</Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
        <Dialog
          open={editOpen}
          onOpenChange={(open) => {
            if (!open) handleCloseEdit();
          }}
        >
          <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Pencil className="h-4 w-4" />
                Edit scopes
              </DialogTitle>
              <DialogDescription>
                Update API scopes for {editingBotKey?.name ?? "this bot"}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label>Scopes</Label>
              <div className="flex flex-col gap-2">
                {BOT_SCOPES.map((scope) => (
                  <div key={scope} className="flex items-center space-x-2">
                    <Checkbox
                      id={`edit-scope-${scope}`}
                      checked={editScopes.includes(scope)}
                      onCheckedChange={() => toggleEditScope(scope)}
                    />
                    <label htmlFor={`edit-scope-${scope}`} className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                      {scope}
                    </label>
                  </div>
                ))}
              </div>
              {missingReadScopeInEdit && (
                <p className="text-xs text-amber-600">
                  Warning: without <code className="rounded bg-muted px-1">multisig:read</code>, <code className="rounded bg-muted px-1">POST /api/v1/botAuth</code> authentication will fail for this bot key.
                </p>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={handleCloseEdit}>
                Cancel
              </Button>
              <Button
                onClick={handleSaveScopes}
                disabled={updateBotKeyScopes.isPending || !editingBotKeyId || editScopes.length === 0}
              >
                {updateBotKeyScopes.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading bots…
          </div>
        ) : !botKeys?.length ? (
          <p className="text-sm text-muted-foreground">No bots yet. Register a bot and claim it to enable API access.</p>
        ) : (
          <ul className="max-h-[36rem] space-y-3 overflow-y-auto pr-1">
            {botKeys.map((key) => {
              const scopes = key.scopes ?? [];
              return (
                <li
                  key={key.id}
                  className="flex flex-col gap-1 rounded-md border p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-all font-medium">{key.name}</span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEditDialog(key.id, scopes)}
                      >
                        Edit scopes
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => {
                          if (confirm("Revoke this bot? The bot will no longer be able to authenticate.")) {
                            if (!userAddress) return;
                            revokeBotKey.mutate({ botKeyId: key.id, requesterAddress: userAddress });
                          }
                        }}
                        disabled={revokeBotKey.isPending || !userAddress}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  <RowLabelInfo
                    label="Key ID"
                    value={getFirstAndLast(key.id, 10, 8)}
                    copyString={key.id}
                  />
                  <div className="flex items-start gap-2">
                    <span className="min-w-20 text-sm font-medium text-muted-foreground">Scopes</span>
                    {scopes.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {scopes.map((scope) => (
                          <Badge key={scope} variant="secondary">
                            {scope}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">No valid scopes configured.</span>
                    )}
                  </div>
                  {key.botUser ? (
                    (() => {
                      const botUser = key.botUser;
                      return (
                    <>
                      <RowLabelInfo
                        label="Bot address"
                        value={getFirstAndLast(botUser.paymentAddress, 12, 8)}
                        copyString={botUser.paymentAddress}
                      />
                      {botUser.displayName && (
                        <RowLabelInfo label="Display name" value={botUser.displayName} />
                      )}

                      <div className="mt-2 space-y-2 rounded-md border p-2">
                        <p className="text-xs font-medium text-muted-foreground">Wallet access</p>

                        {/* All current grants at a glance — not just the one
                            for whichever wallet the dropdown happens to show. */}
                        {key.botWalletAccesses?.length ? (
                          <div className="flex flex-col gap-1.5">
                            {key.botWalletAccesses.map((access) => {
                              const grantWallet = userWallets?.find((w) => w.id === access.walletId);
                              return (
                                <div
                                  key={access.walletId}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1.5"
                                >
                                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className="break-all text-xs font-medium">
                                      {grantWallet?.name || getFirstAndLast(access.walletId, 8, 6)}
                                    </span>
                                    <Badge
                                      variant="outline"
                                      className={
                                        access.role === "cosigner"
                                          ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300"
                                          : "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300"
                                      }
                                    >
                                      {access.role}
                                    </Badge>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 shrink-0 px-2 text-xs text-destructive hover:text-destructive"
                                    onClick={() => {
                                      if (!userAddress) return;
                                      revokeBotAccess.mutate({
                                        requesterAddress: userAddress,
                                        walletId: access.walletId,
                                        botId: botUser.id,
                                      });
                                    }}
                                    disabled={revokeBotAccess.isPending || !userAddress}
                                  >
                                    Revoke
                                  </Button>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            No wallet grants yet — the bot can&apos;t read or draft anywhere until you grant one below.
                          </p>
                        )}

                        {isLoadingWallets ? (
                          <p className="text-xs text-muted-foreground">Loading multisigs...</p>
                        ) : !userWallets?.length ? (
                          <p className="text-xs text-muted-foreground">No multisigs available for access grants.</p>
                        ) : (
                          <>
                            <div data-testid="bot-grant-controls" className="flex min-w-0 flex-wrap items-center gap-2">
                              {(() => {
                                const selectedWalletId = selectedWalletByBot[botUser.id] ?? userWallets[0]?.id ?? "";
                                const currentAccess = key.botWalletAccesses?.find(
                                  (access) => access.walletId === selectedWalletId,
                                );
                                const selectedWallet = userWallets.find((wallet) => wallet.id === selectedWalletId);
                                const canBeCosigner = Boolean(
                                  selectedWallet?.signersAddresses?.includes(botUser.paymentAddress),
                                );
                                const selectedRole = selectedRoleByBot[botUser.id] ?? currentAccess?.role ?? "observer";
                                const effectiveSelectedRole =
                                  selectedRole === "cosigner" && !canBeCosigner ? "observer" : selectedRole;

                                return (
                                  <>
                              <Select
                                value={selectedWalletId}
                                onValueChange={(value) =>
                                  setSelectedWalletByBot((prev) => ({ ...prev, [botUser.id]: value }))
                                }
                              >
                                <SelectTrigger aria-label="Multisig wallet" title={selectedWallet?.name || selectedWalletId} className="min-w-0 flex-[2_1_18rem] [&>span]:min-w-0">
                                  <SelectValue placeholder="Select multisig wallet" />
                                </SelectTrigger>
                                <SelectContent className="w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-2rem)]">
                                  {userWallets.map((wallet) => (
                                    <SelectItem key={wallet.id} value={wallet.id} className="break-all whitespace-normal">
                                      {wallet.name || getFirstAndLast(wallet.id, 8, 6)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Select
                                value={effectiveSelectedRole}
                                onValueChange={(value: BotWalletRole) =>
                                  setSelectedRoleByBot((prev) => ({ ...prev, [botUser.id]: value }))
                                }
                              >
                                <SelectTrigger aria-label="Wallet access role" className="min-w-0 flex-[1_1_10rem]">
                                  <SelectValue placeholder="Select role" />
                                </SelectTrigger>
                                <SelectContent>
                                  {BOT_WALLET_ROLES.map((role) => (
                                    <SelectItem
                                      key={role}
                                      value={role}
                                      disabled={role === "cosigner" && !canBeCosigner}
                                    >
                                      {role}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Button
                                size="sm"
                                variant="outline"
                                className="min-w-0 flex-[1_1_10rem]"
                                onClick={() => {
                                  const walletId = selectedWalletId;
                                  if (!walletId || !userAddress) return;
                                  grantBotAccess.mutate({
                                    requesterAddress: userAddress,
                                    walletId,
                                    botId: botUser.id,
                                    role: effectiveSelectedRole,
                                  });
                                }}
                                disabled={
                                  grantBotAccess.isPending ||
                                  !userAddress ||
                                  !selectedWalletId ||
                                  (!!currentAccess && currentAccess.role === effectiveSelectedRole)
                                }
                              >
                                {grantBotAccess.isPending ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : currentAccess ? (
                                  currentAccess.role === effectiveSelectedRole ? "Role already set" : "Update role"
                                ) : (
                                  "Grant access"
                                )}
                              </Button>
                              {!canBeCosigner && (
                                <p className="basis-full text-xs text-muted-foreground">
                                  Cosigner requires the bot&apos;s address in this wallet&apos;s signer list — observer is the right role for advisory bots.
                                </p>
                              )}
                            </>
                                );
                              })()}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              Select a wallet and role to grant or update bot access.
                            </p>
                          </>
                        )}
                      </div>
                    </>
                      );
                    })()
                  ) : (
                    <p className="text-xs text-muted-foreground">Not registered yet. Use botAuth with this key to register the bot wallet.</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Created {new Date(key.createdAt).toLocaleDateString()}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </CardUI>
  );
}
