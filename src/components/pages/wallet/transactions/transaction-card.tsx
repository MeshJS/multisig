import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";

import { checkSignature, generateNonce } from "@meshsdk/core";
import useMeshWallet from "@/hooks/useMeshWallet";
import CollateralReview from "./collateral-review";
import usePendingTransactionReview from "@/hooks/usePendingTransactionReview";
import { PendingRiskDialog, PendingRiskSummary } from "./pending-risk-review";
import type { RiskContext } from "@/lib/tx-risk/types";
import { baseToDisplay } from "@/lib/tx-draft/decimal";
import { collateralRefs } from "@/lib/tx-draft/collateral";
import useActiveWallet from "@/hooks/useActiveWallet";

import sendDiscordMessage from "@/lib/discord/sendDiscordMessage";
import {
  dateToFormatted,
  getFirstAndLast,
  lovelaceToAda,
  truncateTokenSymbol,
} from "@/utils/strings";
import { useUserStore } from "@/lib/zustand/user";
import useWalletContacts from "@/hooks/useWalletContacts";
import { useWalletsStore } from "@/lib/zustand/wallets";
import { api } from "@/utils/api";
import useAppWallet from "@/hooks/useAppWallet";
import type { WalletProfiles } from "@/hooks/useWalletProfiles";
import { UserProfilePopover } from "@/components/common/UserProfile";
import { useToast } from "@/hooks/use-toast";
import { type Transaction } from "@prisma/client";

import { TooltipProvider, TooltipTrigger } from "@radix-ui/react-tooltip";

import {
  Check,
  Loader,
  MoreVertical,
  X,
  User,
  Copy,
  CheckCircle2,
  XCircle,
  MinusCircle,
  Vote,
  ChevronDown,
  ChevronUp,
  Award,
  UserMinus,
  UserPlus,
  UserCog,
  FileText,
  ExternalLink,
} from "lucide-react";
import { fetchIpfsJson, extractCidPath, ipfsGatewayUrl } from "@/lib/ipfs";
import { ToastAction } from "@/components/ui/toast";
import { Tooltip, TooltipContent } from "@/components/ui/tooltip";
import DiscordIcon from "@/components/common/discordIcon";
import { Button as ShadcnButton } from "@/components/ui/button";
import Button from "@/components/common/button";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import TokenFlowSection from "@/components/common/token-flow/token-flow-section";
import useProposalTitles from "@/hooks/useProposalTitles";
import usePendingEditor from "@/hooks/usePendingEditor";
import usePendingEditorContext from "@/hooks/usePendingEditorContext";
import PayoutTasksBadge from "@/components/pages/wallet/tasks/payout-tasks-badge";
import { getProvider } from "@/utils/get-provider";
import { runPreSignProxyAudit } from "@/utils/preSignProxyAudit";
import { useSiteStore } from "@/lib/zustand/site";
import {
  filterWitnessesToScripts,
  resolveExpectedPaymentScriptCbor,
  mergeSignerWitnesses,
  shouldSubmitMultisigTx,
  submitTxWithScriptRecovery,
} from "@/utils/txSignUtils";
import {
  hasVerifiedPaymentWitness,
  requiredSignerKeyHashes,
  transactionReadiness,
} from "@/utils/transactionReadiness";
/**
 * Renders the voting rationale for a single vote in a pending transaction.
 * Prefers the DB-cached comment (saved when the ballot rationale was drafted /
 * uploaded) so review needs no network call; falls back to resolving the IPFS
 * anchor through /api/ipfs/resolve when there's no cache.
 */
function VoteRationale({
  walletId,
  anchorUrl,
  anchorHash,
}: {
  walletId: string;
  anchorUrl?: string;
  anchorHash?: string;
}) {
  const { data: ballots } = api.ballot.getByWallet.useQuery(
    { walletId },
    { enabled: !!walletId },
  );

  const cachedComment = useMemo(() => {
    if (!ballots) return undefined;
    for (const b of ballots) {
      const urls = b.anchorUrls ?? [];
      const hashes = b.anchorHashes ?? [];
      const comments = b.rationaleComments ?? [];
      const len = Math.max(urls.length, hashes.length, comments.length);
      for (let i = 0; i < len; i++) {
        const urlMatch = !!anchorUrl && !!urls[i] && urls[i] === anchorUrl;
        const hashMatch =
          !!anchorHash && !!hashes[i] && hashes[i] === anchorHash;
        if (urlMatch || hashMatch) {
          const c = comments[i]?.trim();
          if (c) return c;
        }
      }
    }
    return undefined;
  }, [ballots, anchorUrl, anchorHash]);

  const [open, setOpen] = useState(false);
  const [fetched, setFetched] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!open || cachedComment || fetched !== null || !anchorUrl) return;
    let aborted = false;
    setLoading(true);
    setError(false);
    fetchIpfsJson<{ body?: { comment?: string } }>(anchorUrl)
      .then((data) => {
        if (!aborted) setFetched(data?.body?.comment?.trim() ?? "");
      })
      .catch(() => {
        if (!aborted) setError(true);
      })
      .finally(() => {
        if (!aborted) setLoading(false);
      });
    return () => {
      aborted = true;
    };
  }, [open, cachedComment, fetched, anchorUrl]);

  // Nothing to show: no on-chain anchor and no cached draft.
  if (!anchorUrl && !cachedComment) return null;

  const comment = cachedComment ?? (fetched || undefined);
  // Link to the canonical document: a direct http(s) anchor as-is, otherwise the
  // IPFS gateway URL for the CID (a human-openable page, not our JSON proxy).
  const cidPath = anchorUrl ? extractCidPath(anchorUrl) : null;
  const href = anchorUrl
    ? anchorUrl.startsWith("http")
      ? anchorUrl
      : cidPath
        ? ipfsGatewayUrl(cidPath)
        : undefined
    : undefined;

  return (
    <div className="pl-5">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-2">
          <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
            <FileText className="h-3 w-3" />
            <span className="font-medium">Rationale</span>
            {cachedComment && (
              <Badge
                variant="outline"
                className="border-border/50 px-1 py-0 text-[9px] uppercase tracking-wide text-muted-foreground"
              >
                cached
              </Badge>
            )}
            {open ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </CollapsibleTrigger>
          {href && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" />
              <span>source</span>
            </a>
          )}
        </div>
        <CollapsibleContent className="mt-1.5">
          {comment ? (
            <p className="whitespace-pre-wrap rounded-md border border-border/50 bg-muted/30 p-2 text-xs text-foreground/90">
              {comment}
            </p>
          ) : loading ? (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader className="h-3 w-3 animate-spin" />
              <span>Loading rationale…</span>
            </div>
          ) : error ? (
            <p className="text-xs text-muted-foreground">
              Could not load rationale from IPFS.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              No rationale comment attached.
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export default function TransactionCard({
  walletId,
  transaction,
  profiles,
}: {
  walletId: string;
  transaction: Transaction;
  profiles?: WalletProfiles;
}) {
  const { wallet, connected } = useMeshWallet();
  const { activeWallet, isWalletReady, isAnyWalletConnected } =
    useActiveWallet();
  const { appWallet } = useAppWallet();
  const userAddress = useUserStore((state) => state.userAddress);
  // Parse defensively — a malformed txJson (e.g. from a row that slipped past
  // earlier API validation) must not crash the whole Transactions page (#211).
  const txJson = useMemo<any>(() => {
    try {
      return JSON.parse(transaction.txJson);
    } catch {
      return null;
    }
  }, [transaction.txJson]);
  const router = useRouter();
  // Proposal titles for the Votes section, so signers can see what
  // governance action each vote targets.
  const voteProposalIds = useMemo(() => {
    if (!Array.isArray(txJson?.votes)) return [];
    return txJson.votes
      .filter(
        (vote: any) =>
          typeof vote?.vote?.govActionId?.txHash === "string" &&
          typeof vote?.vote?.govActionId?.txIndex === "number",
      )
      .map(
        (vote: any) =>
          `${vote.vote.govActionId.txHash}#${vote.vote.govActionId.txIndex}`,
      );
  }, [txJson]);
  const { resolveProposalTitle } = useProposalTitles(walletId, voteProposalIds);
  const [loading, setLoading] = useState<boolean>(false);
  const [isSignersOpen, setIsSignersOpen] = useState<boolean>(false);
  // Set once an on-chain broadcast succeeds during signing; surfaces a hidden
  // marker (data-testid="tx-broadcast-success") that e2e tests wait on before
  // the pending card is removed by the refetch.
  const [broadcastDone, setBroadcastDone] = useState<boolean>(false);
  const { toast } = useToast();
  const ctx = api.useUtils();
  const network = useSiteStore((state) => state.network);
  const [extraReadiness, setExtraReadiness] = useState<{
    txHex: string;
    network: number;
    ready: boolean;
  }>();
  const hasExtraKeyRequirements = useMemo(() => {
    try {
      return (
        collateralRefs(transaction.txCbor).length > 0 ||
        requiredSignerKeyHashes(transaction.txCbor).length > 0
      );
    } catch {
      return true;
    }
  }, [transaction.txCbor]);
  const blockchainProvider = useMemo(() => getProvider(network), [network]);
  const editorContext = usePendingEditorContext();
  const editor = usePendingEditor(
    transaction,
    editorContext,
    blockchainProvider,
    transaction.state === 0,
  );
  const riskContext = useMemo<RiskContext>(() => {
    if (!appWallet) return { network };
    let cbor = appWallet.scriptCbor ?? "";
    try {
      cbor = resolveExpectedPaymentScriptCbor(appWallet, network) ?? cbor;
    } catch {
      // Invalid derived identity is reported by the assessment.
    }
    return {
      network,
      walletNativeScript: { address: appWallet.address, cbor },
    };
  }, [appWallet, network]);
  const pendingRisk = usePendingTransactionReview({
    txHex: transaction.txCbor,
    context: riskContext,
    identity: JSON.stringify([
      transaction.id,
      walletId,
      appWallet?.id,
      userAddress,
      isWalletReady,
    ]),
    signer: activeWallet,
    enabled: transaction.state === 0,
    provider: blockchainProvider,
  });
  // Pending output values and destinations always come from the actual body.
  // Keep stored metadata only for features outside script-risk review.
  const displayTxJson = useMemo(
    () =>
      transaction.state === 0
        ? {
            ...(txJson ?? {}),
            outputs: pendingRisk.assessment.outputs
              .filter((output) => output.outputRole !== "collateral-return")
              .map((output) => ({
                address: output.address,
                amount: output.assets,
              })),
          }
        : txJson,
    [transaction.state, txJson, pendingRisk.assessment],
  );

  const walletAssetMetadata = useWalletsStore(
    (state) => state.walletAssetMetadata,
  );

  const { mutate: updateTransaction } =
    api.transaction.updateTransaction.useMutation({
      onSuccess: async () => {
        toast({
          title: "Transaction Updated",
          description: "Your transaction has been updated",
          duration: 5000,
        });
        setLoading(false);
        void ctx.transaction.getPendingTransactions.invalidate();
        void ctx.transaction.getAllTransactions.invalidate();
      },
      onError: (e) => {
        console.error(e);
        setLoading(false);
      },
    });

  const { mutate: deleteTransaction } =
    api.transaction.deleteTransaction.useMutation({
      onSuccess: async () => {
        toast({
          title: "Transaction Deleted",
          description: "Your transaction has been deleted",
          duration: 5000,
        });
        setLoading(false);
        void ctx.transaction.getPendingTransactions.invalidate();
        void ctx.transaction.getAllTransactions.invalidate();
      },
      onError: (e) => {
        console.error(e);
        setLoading(false);
      },
    });

  const { data: discordIds } = api.user.getDiscordIds.useQuery({
    addresses: appWallet?.signersAddresses || [],
  });

  // Fetch contacts for address labeling
  const { data: contacts } = useWalletContacts(appWallet?.id);

  // Create contact map
  const contactMap = useMemo(() => {
    if (!contacts) return new Map();
    const map = new Map<
      string,
      { name: string; description?: string | null }
    >();
    contacts.forEach(
      (contact: {
        address: string;
        name: string;
        description?: string | null;
      }) => {
        map.set(contact.address, {
          name: contact.name,
          description: contact.description,
        });
      },
    );
    return map;
  }, [contacts]);

  // Function to get address label
  const getAddressLabel = useMemo(() => {
    return (
      address: string,
    ): { label: string; type: "self" | "signer" | "contact" | "unknown" } => {
      if (!appWallet) return { label: "", type: "unknown" };

      // Check if it's the multisig wallet address
      if (address === appWallet.address) {
        return { label: "Self (Multisig)", type: "self" };
      }

      // Check if it's a signer
      const signerIndex = appWallet.signersAddresses?.findIndex(
        (addr) => addr === address,
      );
      if (signerIndex !== undefined && signerIndex >= 0) {
        const signerDescription =
          appWallet.signersDescriptions?.[signerIndex] ||
          `Signer ${signerIndex + 1}`;
        return { label: signerDescription, type: "signer" };
      }

      // Check if it's a contact
      const contact = contactMap.get(address);
      if (contact) {
        return { label: contact.name, type: "contact" };
      }

      return { label: "", type: "unknown" };
    };
  }, [appWallet, contactMap]);

  async function sendReminder(signerAddress: string) {
    try {
      const discordId = discordIds?.[signerAddress];
      if (!discordId) return;

      if (!appWallet) return;

      await sendDiscordMessage(appWallet.id, "transactionReminder", [discordId]);

      toast({
        title: "Reminder Sent",
        description: "Discord reminder has been sent to the user",
        duration: 5000,
      });
    } catch (error) {
      console.error(error);
      toast({
        title: "Error",
        description:
          "Failed to send Discord reminder. Please make sure the user is in the MeshJS Discord Server.",
        variant: "destructive",
        duration: 5000,
      });
    }
  }

  function handleError(e: any) {
    let hasKnownError = false;

    if (e.code == 2 && e.info == "user declined sign tx") {
      hasKnownError = true;
    }

    if (!hasKnownError) {
      toast({
        title: "Error",
        description: e instanceof Error ? e.message : JSON.stringify(e),
        duration: 10000,
        action: (
          <ToastAction
            altText="Try again"
            onClick={() => {
              navigator.clipboard.writeText(JSON.stringify(e));
              toast({
                title: "Error Copied",
                description: `Error has been copied to your clipboard.`,
                duration: 5000,
              });
            }}
          >
            Copy Error
          </ToastAction>
        ),
        variant: "destructive",
      });
    }
  }

  const reviewOpener = useRef<Element | null>(null);
  async function signTx() {
    reviewOpener.current =
      typeof document === "undefined" ? null : document.activeElement;
    if (!isAnyWalletConnected) {
      throw new Error("Wallet not connected. Please connect a wallet first.");
    }
    if (!userAddress) {
      throw new Error(
        "User address not found. Please ensure your wallet is properly connected.",
      );
    }
    if (!appWallet) {
      throw new Error("Wallet not found. Please try reconnecting your wallet.");
    }
    if (!isWalletReady || !activeWallet) {
      throw new Error(
        "Wallet is not ready. Please wait for the wallet to initialize.",
      );
    }

    try {
      setLoading(true);

      // Proxy safety: ask the server whether this tx moves a proxy auth token away
      // from the wallet (or burns tokens while the proxy holds funds) BEFORE the
      // wallet signs. If we are the final signer we broadcast right after signing,
      // so a refusal from updateTransaction would come too late.
      const review = pendingRisk.capture();
      const assertCurrent = () => {
        if (!review.isCurrent())
          throw new Error(
            "Transaction or account changed. Review again before signing.",
          );
      };
      const preSign = await runPreSignProxyAudit({
        fetchAudit: (input) => ctx.transaction.preSignProxyAudit.fetch(input),
        walletId: appWallet.id,
        txCbor: transaction.txCbor,
      });
      if (!preSign.ok) {
        setLoading(false);
        toast({
          title: "Transaction refused",
          description: preSign.message,
          duration: 10000,
          variant: "destructive",
        });
        return;
      }

      assertCurrent();
      if (!(await review.review())) {
        setLoading(false);
        return;
      }
      assertCurrent();
      const signerWitnessPayload = await activeWallet.signTx(
        transaction.txCbor,
        true,
      );
      assertCurrent();

      const mergeResult = mergeSignerWitnesses(
        transaction.txCbor,
        signerWitnessPayload,
      );
      if (mergeResult.invalidVkeyPubKeysHex.length > 0) {
        setLoading(false);
        console.error(
          "Wallet returned witness that does not verify against tx body hash",
          { invalidVkeyPubKeysHex: mergeResult.invalidVkeyPubKeysHex },
        );
        toast({
          title: "Signature mismatch",
          description:
            "Your wallet's signature doesn't match this transaction's body. The Cardano SDK and your wallet disagree on CBOR encoding. Try a different wallet, or report this with the failing pubkey (see browser console).",
          duration: 10000,
          variant: "destructive",
        });
        return;
      }
      let signedTx = filterWitnessesToScripts(mergeResult.txHex);

      if (!hasVerifiedPaymentWitness(signedTx, userAddress)) {
        throw new Error(
          "The wallet did not return your authorized payment-key signature. Reconnect the correct account and retry.",
        );
      }

      const signedAddresses = Array.from(
        new Set([...transaction.signedAddresses, userAddress]),
      );

      let txHash = "";
      const readiness = await transactionReadiness(
        signedTx,
        shouldSubmitMultisigTx(appWallet, signedAddresses.length),
        blockchainProvider,
        network,
      );
      const submitTx = readiness.ready;
      assertCurrent();

      if (submitTx) {
        const submitResult = await submitTxWithScriptRecovery({
          txHex: signedTx,
          submitter: blockchainProvider,
          appWallet,
          network,
        });
        txHash = submitResult.txHash;
        signedTx = submitResult.txHex;
        setBroadcastDone(true);
      }

      updateTransaction({
        transactionId: transaction.id,
        txCbor: signedTx,
        signedAddresses: signedAddresses,
        rejectedAddresses: transaction.rejectedAddresses,
        state: submitTx ? 1 : 0,
        txHash: txHash,
      });
    } catch (e) {
      console.error(e);
      setLoading(false);
      handleError(e);
    }
  }

  async function rejectTx() {
    if (!userAddress) throw new Error("User address not found");
    if (!wallet) throw new Error("No connected wallet");

    try {
      setLoading(true);
      const userRewardAddress = (await wallet.getRewardAddresses())[0];
      const nonce = generateNonce("Reject this transaction: ");
      const signature = await wallet.signData(nonce, userRewardAddress);
      const result = await checkSignature(nonce, signature);

      const rejectedAddresses = transaction.rejectedAddresses;
      rejectedAddresses.push(userAddress);

      if (result) {
        updateTransaction({
          transactionId: transaction.id,
          txCbor: transaction.txCbor,
          signedAddresses: transaction.signedAddresses,
          rejectedAddresses: rejectedAddresses,
          state: transaction.state,
        });
      }
    } catch (e) {
      console.error(e);
      toast({
        title: "Transaction Updated",
        description: "Your transaction has been updated",
        duration: 5000,
      });
      navigator.clipboard.writeText(JSON.stringify(e));
    }
    setLoading(false);
  }

  async function deleteTx() {
    setLoading(true);
    deleteTransaction({
      transactionId: transaction.id,
    });
  }

  // for checking only
  // useEffect(() => {
  //   function getBech32(publicKey: string) {
  //     const address = csl.EnterpriseAddress.new(
  //       csl.NetworkId.mainnet().kind(), // change network here
  //       csl.Credential.from_keyhash(
  //         csl.PublicKey.from_bech32(publicKey).hash(),
  //       ),
  //     )
  //       .to_address()
  //       .to_bech32();
  //     return address;
  //   }

  //   const txcbor =
  //     "84a300d90102818258209407c9436202687c4a89404c02e0ff2d04d2f67d7baa78933f02732db232a52d010182825839115b5e8a6a0841092c8e7b35eee23065659eb3f3677a0d60f6e8e9f24a9d4dcd7e454d2434164f4efb8edeb358d86a1dad9ec6224cfcbce3e61a00a7d8c082583911d90ec48b994d1a164be3f92b3e36453aa835331c275f170f7196899f9d4dcd7e454d2434164f4efb8edeb358d86a1dad9ec6224cfcbce3e61b00000016ff0142fd021a00030b85a20082825820f11443b4cf980f156472196a7f5f62cd66148c01e9c27dfd66a4688c24e44ffd58400df2837cf1368740ecbfcc8547f3e142281f3298a857b5b849e0079267f7cd2c87f3bd651a9768b2d6a407009e2669a7a879efe07ef3f8d1ee0d17bee41c0e0f825820ccce8b734cd72c3216a24c8458bb227135a84c10e0cacceaebcf4159d2d3b8915840c4de6edef2cfda3cb407a4d5ace27c67e18760374d424e9cbb74198b490c45aa1c96def7c0f47c33d9ce29bc8006e93e93f181f2e15caf73903390d9e921b20c01d9010281830304868200581cda5c4cbb27c2481c188e5ee601ad7b92e6b10301522545bcb256bb848200581cc4f540c890e6bccfa8d1efde2f3f67a489df09a2a1de8efbe45694d58200581c5859238a6c56239a86c48012e0e3d12b68ba09efa2f9abf2f0038f0b8200581cbc12c8d159e2f49d665b1c551f982e9b38d415f5d3941d1f76d903508200581c626da6df5c85bd2aa85d199d57af350cd583d2913ed98b168374a5d58200581c77dff27e22e60be84a10fb2b5fac36955a7bc1be3c611a6e4581e569f5f6";
  //   const tx = csl.Transaction.from_hex(txcbor);
  //   const vkeys = tx.witness_set().vkeys();
  //   const len = vkeys?.len() || 0;
  //   for (let i = 0; i < len; i++) {
  //     const pubkey = vkeys?.get(i).vkey().public_key().to_bech32();
  //     if (pubkey) {
  //       const address = getBech32(pubkey);
  //       console.log("address", address);
  //     }
  //   }
  // }, []);

  const outputList = useMemo((): React.ReactElement => {
    if (!displayTxJson || !Array.isArray(displayTxJson.outputs)) {
      return <></>;
    }
    return (
      <>
        {displayTxJson.outputs.map((output: any, i: number) => {
          return (
            <div key={i} className="flex items-start gap-3 py-1">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">
                  {output.amount.map((unit: any, j: number) => {
                    const assetMetadata = walletAssetMetadata[unit.unit];
                    const decimals =
                      unit.unit === "lovelace"
                        ? 6
                        : (assetMetadata?.decimals ?? 0);
                    const assetName =
                      unit.unit === "lovelace"
                        ? "₳"
                        : assetMetadata?.ticker
                          ? `$${truncateTokenSymbol(assetMetadata.ticker)}`
                          : truncateTokenSymbol(unit.unit);
                    return (
                      <span key={`${unit.unit}-${j}`}>
                        {j > 0 && " + "}
                        {baseToDisplay(String(unit.quantity), decimals)}{" "}
                        {assetName}
                        {unit.unit !== "lovelace" && (
                          <span className="block break-all text-xs font-normal">
                            {unit.quantity} base units · {unit.unit}
                          </span>
                        )}
                      </span>
                    );
                  })}
                </div>
                <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                    to{" "}
                    {output.address.length > 20
                      ? `${output.address.slice(0, 10)}...${output.address.slice(-10)}`
                      : output.address}
                  </span>
                  {(() => {
                    const addressLabel = getAddressLabel(output.address);
                    if (addressLabel.label) {
                      // Use shorter label on mobile for "Self (Multisig)"
                      const displayLabel =
                        addressLabel.type === "self" &&
                        addressLabel.label === "Self (Multisig)"
                          ? "Self"
                          : addressLabel.label;

                      return (
                        <Badge
                          variant="outline"
                          className={cn(
                            "max-w-full shrink-0 text-xs",
                            addressLabel.type === "self" &&
                              "border-blue-500 text-blue-700 dark:text-blue-400",
                            addressLabel.type === "signer" &&
                              "border-green-500 text-green-700 dark:text-green-400",
                            addressLabel.type === "contact" &&
                              "border-purple-500 text-purple-700 dark:text-purple-400",
                          )}
                          title={
                            addressLabel.label !== displayLabel
                              ? addressLabel.label
                              : undefined
                          }
                        >
                          <span className="hidden sm:inline">
                            {addressLabel.label}
                          </span>
                          <span className="sm:hidden">{displayLabel}</span>
                        </Badge>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>
            </div>
          );
        })}
      </>
    );
  }, [displayTxJson, walletAssetMetadata, getAddressLabel]);

  function handleRemindAll() {
    appWallet?.signersAddresses.map((signerAddress) => {
      if (!transaction.signedAddresses.includes(signerAddress)) {
        sendReminder(signerAddress);
      }
    });
  }

  function VoteBadge({ voteKind }: { voteKind: "Yes" | "No" | "Abstain" }) {
    const config = {
      Yes: {
        icon: CheckCircle2,
        className:
          "bg-green-500/20 text-green-600 dark:text-green-400 border-green-500/30",
      },
      No: {
        icon: XCircle,
        className:
          "bg-red-500/20 text-red-600 dark:text-red-400 border-red-500/30",
      },
      Abstain: {
        icon: MinusCircle,
        className: "bg-muted text-muted-foreground border-border/50",
      },
    };

    const { icon: Icon, className } = config[voteKind];

    return (
      <Badge
        variant="outline"
        className={`flex items-center gap-1.5 text-xs font-semibold ${className}`}
      >
        <Icon className="h-3 w-3" />
        <span>{voteKind}</span>
      </Badge>
    );
  }

  if (!appWallet) return <></>;

  // Calculate signing threshold info
  const signersCount = appWallet.signersAddresses.length;
  const requiredSigners = appWallet.numRequiredSigners ?? signersCount;
  const signedCount = transaction.signedAddresses.length;
  const rejectedCount = transaction.rejectedAddresses.length;

  const getSignersText = () => {
    if (appWallet.type === "all") {
      return `All ${signersCount} signers required`;
    } else if (appWallet.type === "any") {
      return `Any of ${signersCount} signers`;
    } else {
      return `${requiredSigners} of ${signersCount} signers`;
    }
  };

  const getRequiredCount = () => {
    if (appWallet.type === "all") {
      return signersCount;
    } else if (appWallet.type === "any") {
      return 1;
    } else {
      return requiredSigners;
    }
  };

  const requiredCount = getRequiredCount();
  const isComplete =
    signedCount >= requiredCount &&
    (!hasExtraKeyRequirements ||
      (extraReadiness?.txHex === transaction.txCbor &&
        extraReadiness.network === network &&
        extraReadiness.ready));
  const progressPercentage = Math.min((signedCount / signersCount) * 100, 100);
  const thresholdPercentage = (requiredCount / signersCount) * 100;
  const pendingCount = signersCount - signedCount - rejectedCount;

  return (
    <Card
      id={`tx-${transaction.id}`}
      className="w-full scroll-mt-24 self-start overflow-hidden"
      data-testid={`tx-card-${transaction.id}`}
    >
      {broadcastDone && (
        <span data-testid="tx-broadcast-success" className="sr-only" />
      )}
      <CardHeader className="flex flex-col gap-3 bg-muted/50 p-4 sm:p-6">
        <div className="flex w-full flex-row items-start">
          <div className="grid min-w-0 flex-1 gap-0.5 pr-2">
            <CardTitle className="group flex flex-wrap items-center gap-2 break-words text-base sm:text-lg">
              {transaction.description}
              {appWallet && (
                <PayoutTasksBadge txJson={txJson} walletId={appWallet.id} />
              )}
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm">
              {dateToFormatted(transaction.createdAt)}
            </CardDescription>
          </div>
          <div className="ml-auto flex flex-shrink-0 items-center gap-1">
            {/* <Button size="sm" variant="outline" className="h-8 gap-1">
                    <Truck className="h-3.5 w-3.5" />
                    <span className="lg:sr-only xl:not-sr-only xl:whitespace-nowrap">
                      Track Order
                    </span>
                  </Button> */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <ShadcnButton size="icon" variant="outline" className="h-8 w-8">
                  <MoreVertical className="h-3.5 w-3.5" />
                  <span className="sr-only">More</span>
                </ShadcnButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => {
                    navigator.clipboard.writeText(transaction.txJson);
                    toast({
                      title: "Copied",
                      description: "JSON copied to clipboard",
                      duration: 5000,
                    });
                  }}
                >
                  Copy Tx JSON
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    navigator.clipboard.writeText(transaction.txCbor);
                    toast({
                      title: "Copied",
                      description: "CBOR copied to clipboard",
                      duration: 5000,
                    });
                  }}
                >
                  Copy Tx CBOR
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {transaction.state === 0 && (
                  <DropdownMenuItem
                    disabled={editor.loading}
                    data-testid={`edit-in-builder-${transaction.id}`}
                    onClick={(event) => {
                      if (!editor.result?.compatible) {
                        event.preventDefault();
                        editor.retry();
                        return;
                      }
                      void router.push(
                        `/wallets/${walletId}/build?tx=${transaction.id}`,
                      );
                    }}
                  >
                    <div className="flex flex-col">
                      <span>Edit in Builder</span>
                      {!editor.result?.compatible && (
                        <span className="text-xs text-muted-foreground">
                          {editor.loading
                            ? "Checking original transaction and chain inputs…"
                            : `${editor.result?.reasons[0]} Select to retry.`}
                        </span>
                      )}
                    </div>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => {
                    deleteTx(); // todo add confirmation
                  }}
                >
                  Delete Transaction
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Signing Threshold - Person Icons with Progress Bar */}
        <div className="w-full border-t border-border/30 pt-3">
          <div className="space-y-3">
            <div className="text-xs font-medium text-muted-foreground">
              <b>Threshold:</b> {getSignersText()}
            </div>
            {/* Progress Bar with Icons */}
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="relative rounded-lg border bg-muted/30 p-3">
                    {/* Person Icons distributed along the progress bar */}
                    <div
                      className="mb-3 grid w-full"
                      style={{
                        gridTemplateColumns: `repeat(${signersCount}, 1fr)`,
                        height: "24px",
                      }}
                    >
                      {Array.from({ length: signersCount }).map((_, index) => {
                        let iconColor = "text-muted-foreground opacity-30"; // Light gray (not required, not signed)

                        if (index < signedCount) {
                          iconColor = "text-green-500 dark:text-green-400"; // Green (signed, starting from left)
                        } else if (index < requiredCount) {
                          iconColor = "text-foreground opacity-100"; // White (threshold requirement, not signed)
                        }

                        return (
                          <div
                            key={index}
                            className="flex items-center justify-center"
                          >
                            <User
                              className={`h-5 w-5 sm:h-6 sm:w-6 ${iconColor}`}
                            />
                          </div>
                        );
                      })}
                    </div>
                    {/* Progress Bar */}
                    <div className="relative h-2.5 w-full cursor-help overflow-visible rounded-full bg-muted shadow-inner">
                      <div
                        className="absolute bottom-0 top-0 z-10 w-0.5 bg-foreground/40"
                        style={{ left: `${thresholdPercentage}%` }}
                      >
                        <div className="absolute -top-0.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-foreground/60" />
                      </div>
                      <div
                        className={`relative h-full rounded-full transition-all duration-500 ease-out ${
                          isComplete
                            ? "bg-gradient-to-r from-green-500 to-green-600 shadow-sm shadow-green-500/50"
                            : "bg-gradient-to-r from-primary to-primary/90"
                        }`}
                        style={{ width: `${progressPercentage}%` }}
                      />
                    </div>
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <div className="space-y-1 text-xs">
                    <div className="font-semibold">{getSignersText()}</div>
                    <div className="text-muted-foreground">
                      {signedCount} signed
                      {rejectedCount > 0 && ` • ${rejectedCount} rejected`}
                      {pendingCount > 0 && ` • ${pendingCount} pending`}
                    </div>
                    <div className="text-muted-foreground">
                      Progress: {signedCount} / {requiredCount} required
                    </div>
                  </div>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-4 text-sm sm:p-6">
        <div className="mx-auto grid w-full max-w-4xl gap-3 sm:gap-4">
          {!txJson && (
            <p role="status">
              Stored transaction details are unavailable. Review the transaction
              outputs and script risks below.
            </p>
          )}
          {displayTxJson?.outputs?.length > 0 && (
            <>
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Sending
                </div>
                <div className="space-y-2 rounded-lg border border-border/50 bg-muted/30 p-3">
                  {outputList}
                </div>
              </div>
              <Separator className="my-2" />
            </>
          )}

          {/* Votes Section */}
          {txJson?.votes && txJson.votes.length > 0 && (
            <>
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Votes
                </div>
                <div className="space-y-3 rounded-lg border border-border/50 bg-muted/30 p-3">
                  {txJson.votes.map((vote: any, index: number) => {
                    const voteKind = vote.vote?.votingProcedure?.voteKind;
                    let voteKindDisplay: "Yes" | "No" | "Abstain" = "Abstain";
                    if (voteKind) {
                      const normalized = voteKind.toLowerCase();
                      if (normalized === "yes") {
                        voteKindDisplay = "Yes";
                      } else if (normalized === "no") {
                        voteKindDisplay = "No";
                      } else {
                        voteKindDisplay = "Abstain";
                      }
                    }
                    const drepId = vote.vote?.voter?.drepId || "Unknown";
                    const govActionId = vote.vote?.govActionId;
                    const govActionHash = govActionId?.txHash || "Unknown";
                    const govActionIndex = govActionId?.txIndex ?? "Unknown";
                    const anchor = vote.vote?.votingProcedure?.anchor;
                    const anchorUrl: string | undefined = anchor?.anchorUrl;
                    const anchorHash: string | undefined =
                      anchor?.anchorDataHash;
                    const proposalTitle = resolveProposalTitle(
                      `${govActionHash}#${govActionIndex}`,
                    );

                    return (
                      <div key={index} className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <VoteBadge voteKind={voteKindDisplay} />
                          <span className="text-xs text-muted-foreground">
                            on
                          </span>
                          <div className="flex min-w-0 items-center gap-1.5">
                            <Vote className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span
                              className="truncate text-xs font-medium"
                              title={proposalTitle}
                            >
                              {proposalTitle ?? "Governance Action"}
                            </span>
                          </div>
                        </div>
                        <div className="space-y-1.5 pl-5">
                          <div className="text-xs text-muted-foreground">
                            <span className="font-medium">DRep:</span>{" "}
                            <span className="font-mono">
                              {getFirstAndLast(drepId)}
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            <span className="font-medium">Action ID:</span>{" "}
                            <span className="font-mono">
                              {getFirstAndLast(govActionHash)}#{govActionIndex}
                            </span>
                          </div>
                        </div>
                        <VoteRationale
                          walletId={walletId}
                          anchorUrl={anchorUrl}
                          anchorHash={anchorHash}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
              <Separator className="my-2" />
            </>
          )}

          {/* Certificates Section */}
          {txJson?.certificates && txJson.certificates.length > 0 && (
            <>
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Certificates
                </div>
                <div className="space-y-3 rounded-lg border border-border/50 bg-muted/30 p-3">
                  {txJson.certificates.map((cert: any, index: number) => {
                    const certType = cert.certType?.type;
                    let certIcon = Award;
                    let certLabel = "Certificate";
                    let certColor = "text-muted-foreground";
                    let certDetails: React.ReactNode = null;

                    if (certType === "DRepDeregistration") {
                      certIcon = UserMinus;
                      certLabel = "DRep Deregistration";
                      certColor = "text-orange-500 dark:text-orange-400";
                      const drepId = cert.certType?.drepId || "Unknown";
                      const coin = cert.certType?.coin;
                      certDetails = (
                        <div className="space-y-1.5 pl-5">
                          <div className="text-xs text-muted-foreground">
                            <span className="font-medium">DRep ID:</span>{" "}
                            <span className="font-mono">
                              {getFirstAndLast(drepId)}
                            </span>
                          </div>
                          {coin && (
                            <div className="text-xs text-muted-foreground">
                              <span className="font-medium">Refund:</span>{" "}
                              <span className="font-medium text-green-500 dark:text-green-400">
                                +{lovelaceToAda(parseInt(coin))} ₳
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    } else if (certType === "DRepRegistration") {
                      certIcon = UserPlus;
                      certLabel = "DRep Registration";
                      certColor = "text-blue-500 dark:text-blue-400";
                      const drepId = cert.certType?.drepId || "Unknown";
                      const deposit = cert.certType?.deposit;
                      certDetails = (
                        <div className="space-y-1.5 pl-5">
                          <div className="text-xs text-muted-foreground">
                            <span className="font-medium">DRep ID:</span>{" "}
                            <span className="font-mono">
                              {getFirstAndLast(drepId)}
                            </span>
                          </div>
                          {deposit && (
                            <div className="text-xs text-muted-foreground">
                              <span className="font-medium">Deposit:</span>{" "}
                              <span className="font-medium text-red-500 dark:text-red-400">
                                -{lovelaceToAda(parseInt(deposit))} ₳
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    } else if (certType === "DRepUpdate") {
                      certIcon = UserCog;
                      certLabel = "DRep Update";
                      certColor = "text-purple-500 dark:text-purple-400";
                      const drepId = cert.certType?.drepId || "Unknown";
                      certDetails = (
                        <div className="space-y-1.5 pl-5">
                          <div className="text-xs text-muted-foreground">
                            <span className="font-medium">DRep ID:</span>{" "}
                            <span className="font-mono">
                              {getFirstAndLast(drepId)}
                            </span>
                          </div>
                        </div>
                      );
                    }

                    const Icon = certIcon;

                    return (
                      <div key={index} className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div
                            className={`flex items-center gap-1.5 ${certColor}`}
                          >
                            <Icon className="h-4 w-4" />
                            <span className="text-xs font-medium">
                              {certLabel}
                            </span>
                          </div>
                        </div>
                        {certDetails}
                      </div>
                    );
                  })}
                </div>
              </div>
              <Separator className="my-2" />
            </>
          )}

          {/* Token Flow - Collapsible */}
          <TokenFlowSection
            source={{
              type: "pending",
              txId: transaction.id,
              txJson: displayTxJson ?? {},
              description: transaction.description,
            }}
            appWallet={appWallet}
          />

          {/* Signers List - Collapsible */}
          <Collapsible open={isSignersOpen} onOpenChange={setIsSignersOpen}>
            <CollapsibleTrigger className="group flex w-full items-center justify-between rounded-lg border border-border/50 bg-muted/30 p-3 transition-colors hover:bg-muted/50">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Signers ({signersCount})
              </div>
              {isSignersOpen ? (
                <ChevronUp className="h-4 w-4 text-muted-foreground transition-transform" />
              ) : (
                <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform" />
              )}
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 space-y-3">
              {/* Remind All Button */}
              {pendingCount > 0 && (
                <div className="pb-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleRemindAll}
                    className="w-full transition-colors hover:border-primary/50 hover:bg-primary/10"
                  >
                    <div className="flex flex-row items-center gap-1.5">
                      <DiscordIcon className="h-3.5 w-3.5" />
                      <span>Remind All Signers</span>
                    </div>
                  </Button>
                </div>
              )}
              {appWallet.signersAddresses.map((signerAddress, index) => {
                const hasSigned =
                  transaction.signedAddresses.includes(signerAddress);
                const hasRejected =
                  transaction.rejectedAddresses.includes(signerAddress);
                const isPending = !hasSigned && !hasRejected;
                const isYou = signerAddress === userAddress;
                const profile = profiles?.[signerAddress];
                const role = appWallet.signersDescriptions[index]?.trim() || `Signer ${index + 1}`;
                const canRemind =
                  !isYou &&
                  isPending &&
                  discordIds &&
                  Object.keys(discordIds).includes(signerAddress);

                return (
                  <div
                    key={`${index}:${signerAddress}`}
                    className={`flex items-center gap-3 rounded-lg border p-3.5 transition-all hover:shadow-sm ${
                      hasSigned
                        ? "border-green-500/30 bg-green-500/10 hover:bg-green-500/15"
                        : hasRejected
                          ? "border-red-500/30 bg-red-500/10 hover:bg-red-500/15"
                          : isYou
                            ? "border-primary/20 bg-primary/5 hover:bg-primary/10"
                            : "border-border/40 bg-muted/40 hover:bg-muted/60"
                    }`}
                  >
                    <div
                      className={`flex-shrink-0 ${
                        hasSigned
                          ? "text-green-600 dark:text-green-400"
                          : hasRejected
                            ? "text-red-600 dark:text-red-400"
                            : "text-muted-foreground"
                      }`}
                    >
                      {hasSigned ? (
                        <div className="rounded-full border border-green-500/30 bg-green-500/20 p-2">
                          <CheckCircle2 className="h-4 w-4" />
                        </div>
                      ) : hasRejected ? (
                        <div className="rounded-full border border-red-500/30 bg-red-500/20 p-2">
                          <X className="h-4 w-4" />
                        </div>
                      ) : (
                        <div className="rounded-full border border-border/50 bg-muted p-2">
                          <User className="h-4 w-4" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                          {role}
                        </div>
                        {isYou && (
                          <span className="rounded-full border border-primary/30 bg-primary/20 px-2 py-0.5 text-xs font-semibold text-primary">
                            You
                          </span>
                        )}
                      </div>
                      {profile && (
                        <div className="mt-1 flex min-w-0 items-center gap-2">
                          <UserProfilePopover profile={profile} address={signerAddress} signerLabel={role} />
                          {profile.displayName && (
                            <span dir="auto" className="truncate text-xs text-muted-foreground">
                              {profile.displayName}
                            </span>
                          )}
                        </div>
                      )}
                      <button
                        disabled={!signerAddress}
                        title={signerAddress || undefined}
                        onClick={() => {
                          navigator.clipboard.writeText(signerAddress);
                          toast({
                            title: "Signer identifier copied",
                            duration: 2000,
                          });
                        }}
                        className="group mt-1 flex max-w-full items-center gap-1.5 break-all font-mono text-xs text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <span>{signerAddress ? getFirstAndLast(signerAddress) : "Unresolved signer"}</span>
                        {signerAddress && <Copy className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-100" />}
                      </button>
                    </div>
                    {canRemind && (
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => sendReminder(signerAddress)}
                              className="h-8 flex-shrink-0 px-2"
                            >
                              <div className="flex flex-row items-center gap-1.5">
                                <DiscordIcon className="h-3.5 w-3.5" />
                                <span className="hidden text-xs sm:inline">
                                  Remind
                                </span>
                              </div>
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            <p>Send a Discord reminder</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    )}
                  </div>
                );
              })}
            </CollapsibleContent>
          </Collapsible>
        </div>
      </CardContent>

      {transaction.state === 0 && (
        <PendingRiskSummary
          assessment={pendingRisk.assessment}
          network={network}
          loading={pendingRisk.loading}
          retry={pendingRisk.retry}
        />
      )}
      {pendingRisk.dialog && (
        <PendingRiskDialog
          returnFocus={reviewOpener.current}
          key={pendingRisk.dialog.id}
          assessment={pendingRisk.dialog.assessment}
          network={network}
          onDecision={pendingRisk.decide}
        />
      )}
      {transaction.state === 0 && (
        <CollateralReview
          txHex={transaction.txCbor}
          network={network}
          onReadiness={setExtraReadiness}
        />
      )}
      {transaction.state === 0 &&
        userAddress &&
        (!transaction.signedAddresses.includes(userAddress) ||
          (transaction.state === 0 && hasExtraKeyRequirements)) &&
        !transaction.rejectedAddresses.includes(userAddress) && (
          <CardFooter className="flex items-center gap-2 border-t bg-muted/50 px-4 py-3 sm:px-6">
            <Button
              data-testid={`sign-button-${transaction.id}`}
              onClick={() => signTx()}
              disabled={loading}
              loading={loading}
              className={`relative h-10 flex-1 overflow-hidden transition-all duration-300 ${
                loading
                  ? "cursor-wait bg-primary/90 shadow-lg shadow-primary/20"
                  : ""
              }`}
            >
              {loading ? (
                <>
                  <span className="hidden sm:inline">
                    Signing Transaction...
                  </span>
                  <span className="sm:hidden">Signing...</span>
                  <span className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-white/20 to-transparent" />
                </>
              ) : (
                "Approve & Sign"
              )}
            </Button>
            {!loading && (
              <Button
                variant="destructive"
                onClick={() => rejectTx()}
                className="group flex h-10 w-10 flex-shrink-0 items-center justify-center gap-2 overflow-hidden px-0 transition-all duration-300 ease-in-out sm:hover:w-auto sm:hover:min-w-[90px] sm:hover:px-3"
                title="Reject"
              >
                <X className="h-4 w-4 flex-shrink-0" />
                <span className="hidden max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-300 sm:inline-block sm:group-hover:max-w-[60px] sm:group-hover:opacity-100">
                  Reject
                </span>
              </Button>
            )}
          </CardFooter>
        )}

      {(appWallet.type == "atLeast" &&
        transaction.rejectedAddresses.length >=
          appWallet.numRequiredSigners!) ||
        (appWallet.type == "all" &&
          transaction.rejectedAddresses.length ==
            appWallet.signersAddresses.length) ||
        (appWallet.type == "any" && (
          <>
            <CardFooter className="flex items-center justify-center border-t bg-muted/50 px-4 py-3 sm:px-6">
              <Button
                variant="destructive"
                onClick={() => deleteTx()}
                disabled={loading}
                loading={loading}
                hold={3000}
                className="w-full sm:w-auto"
              >
                Delete Transaction
              </Button>
            </CardFooter>
          </>
        ))}
    </Card>
  );
}
