import { Minus } from "lucide-react";
import { useState, useCallback } from "react";
import useAppWallet from "@/hooks/useAppWallet";
import useActiveWallet from "@/hooks/useActiveWallet";
import { useSiteStore } from "@/lib/zustand/site";
import { getTxBuilder } from "@/utils/get-tx-builder";

import useTransaction from "@/hooks/useTransaction";
import DRepForm from "./drepForm";
import { getDRepMetadata } from "./drepMetadata";
import { hashDrepAnchor } from "@meshsdk/core";
import type { UTxO } from "@meshsdk/core";
import router from "next/router";
import useMultisigWallet from "@/hooks/useMultisigWallet";
import { useProxy } from "@/hooks/useProxy";
import { MeshProxyContract } from "@/components/multisig/proxy/offchain";
import { ProxyModeNotice } from "@/components/multisig/proxy/ProxyModeNotice";
import { proxyModeBlockedMessage, resolveProxyMode } from "@/lib/proxy/proxyMode";
import { api } from "@/utils/api";
import { useToast } from "@/hooks/use-toast";

import { applyDRepCert } from "@/lib/tx-builders/buildDRepCertTx";
import { pinJsonDocument } from "@/lib/governance/pinDocument";
import { getFriendlyError } from "@/utils/errors";

interface UpdateDRepProps {
  onClose?: () => void;
}

export default function UpdateDRep({ onClose }: UpdateDRepProps = {}) {
  const { appWallet } = useAppWallet();
  const { activeWallet, userAddress } = useActiveWallet();
  const network = useSiteStore((state) => state.network);
  const loading = useSiteStore((state) => state.loading);
  const setLoading = useSiteStore((state) => state.setLoading);
  const { newTransaction } = useTransaction();
  const { toast } = useToast();
  const { multisigWallet } = useMultisigWallet();
  const { selectedProxyId } = useProxy();

  // UTxO selection state
  const [manualUtxos, setManualUtxos] = useState<UTxO[]>([]);

  // Get proxies for proxy mode
  const { data: proxies, isError: proxiesLoadFailed } = api.proxy.getProxiesByUserOrWallet.useQuery(
    { 
      walletId: appWallet?.id || undefined,
      userAddress: userAddress || undefined,
    },
    { enabled: !!(appWallet?.id || userAddress) }
  );

  // A selected proxy that hasn't loaded or isn't this wallet's blocks the
  // action instead of falling back to the wallet's own DRep (see resolveProxyMode).
  const proxyMode = resolveProxyMode({
    selectedProxyId,
    proxies,
    loadFailed: proxiesLoadFailed,
  });
  const hasValidProxy = proxyMode.kind === "proxy";
  const proxyBlockedMessage = proxyModeBlockedMessage(proxyMode);

  // Helper function to get multisig inputs (like in register component)
  const getMsInputs = useCallback(async (): Promise<{ utxos: UTxO[]; walletAddress: string }> => {
    const walletAddress = multisigWallet?.getScript().address ?? appWallet?.address;
    if (!walletAddress) {
      throw new Error("Multisig wallet address not available");
    }
    if (!manualUtxos || manualUtxos.length === 0) {
      throw new Error("No UTxOs selected. Please select UTxOs from the selector.");
    }
    return { utxos: manualUtxos, walletAddress };
  }, [multisigWallet?.getScript().address, appWallet?.address, manualUtxos]);
  const [formState, setFormState] = useState({
    givenName: "",
    bio: "",
    motivations: "",
    objectives: "",
    qualifications: "",
    email: "",
    imageUrl: "",
    imageSha256: "",
    links: [""],
    identities: [""],
  });

  async function createAnchor(): Promise<{
    anchorUrl: string;
    anchorJson: object;
  }> {
    if (!appWallet) {
      throw new Error("Wallet not connected");
    }
    // Note: multisigWallet can be undefined for legacy wallets, which is handled in updateDrep()
    // Get metadata with both compacted (for upload) and normalized (for hashing) forms
    const metadataResult = await getDRepMetadata(
      formState,
      appWallet,
    );

    // Upload the compacted JSON-LD (readable format). Throws with a readable
    // reason if the pin fails, so no certificate is built without an anchor.
    const anchorUrl = await pinJsonDocument(
      `drep/${formState.givenName}.jsonld`,
      JSON.stringify(metadataResult.compacted, null, 2), // Pretty print for readability
      "Metadata",
    );

    // Return the raw JSON-LD object; the hash is computed deterministically inside the tx builder
    return { anchorUrl, anchorJson: metadataResult.compacted };
  }

  async function updateProxyDrep(): Promise<void> {
    if (!activeWallet || !userAddress || !appWallet) {
      throw new Error("Wallet not connected");
    }
    if (proxyMode.kind !== "proxy") {
      // updateDrep() refuses a blocked mode itself; with no proxy selected
      // this is the standard update the user asked for.
      return updateDrep();
    }
    const proxy = proxyMode.proxy;

    setLoading(true);

    try {
      // Create anchor metadata
      const { anchorUrl, anchorJson } = await createAnchor();

      // Get multisig inputs
      const { utxos, walletAddress } = await getMsInputs();

      // Create proxy contract instance
      const txBuilder = await getTxBuilder(network);
      const proxyContract = new MeshProxyContract(
        {
          mesh: txBuilder,
          wallet: activeWallet,
          networkId: network,
        },
        {
          paramUtxo: JSON.parse(proxy.paramUtxo),
          proxyAddress: proxy.proxyAddress,
        },
        appWallet.scriptCbor,
      );

      // Update DRep using proxy
      const txHex = await proxyContract.updateProxyDrep(anchorUrl, anchorJson, utxos, walletAddress);

      await newTransaction({
        txBuilder: txHex,
        description: "Proxy DRep update",
        toastMessage: "Proxy DRep update transaction has been created",
      });

      if (onClose) {
        onClose();
      } else {
        router.push(`/wallets/${appWallet.id}/governance`);
      }
    } catch (error) {
      console.error("Proxy DRep update error:", error);
      // DRepForm only logs a rejected submit, so this toast is the user's
      // only sign that nothing was created (e.g. the metadata pin failed).
      toast({
        title: "Update Failed",
        description: getFriendlyError(error),
        variant: "destructive",
        duration: 10000,
      });
      throw error;
    } finally {
      setLoading(false);
    }
  }

  async function updateDrep(): Promise<void> {
    if (proxyBlockedMessage) {
      toast({ ...proxyBlockedMessage, variant: "destructive", duration: 5000 });
      throw new Error(proxyBlockedMessage.description);
    }
    if (!activeWallet || !userAddress || !appWallet)
      throw new Error("Wallet not connected");

    setLoading(true);
    const txBuilder = await getTxBuilder(network);
    
    // For legacy wallets (no multisigWallet), use appWallet values directly (preserves input order)
    // For SDK wallets, use multisigWallet to compute DRep ID and script
    let dRepId: string;
    let drepCbor: string;
    let scriptCbor: string;
    let changeAddress: string;
    
    if (multisigWallet) {
      const drepData = multisigWallet.getDRep(appWallet);
      if (!drepData) {
        throw new Error("DRep not found");
      }
      dRepId = drepData.dRepId;
      drepCbor = drepData.drepCbor;
      const multisigScript = multisigWallet.getScript();
      const multisigScriptCbor = multisigScript.scriptCbor;
      const appScriptCbor = appWallet.scriptCbor;
      if (!multisigScriptCbor && !appScriptCbor) {
        throw new Error("Script CBOR not found");
      }
      scriptCbor = multisigWallet.getKeysByRole(3) ? (multisigScriptCbor || appScriptCbor) : (appScriptCbor || multisigScriptCbor!);
      changeAddress = multisigScript.address;
    } else {
      // Legacy wallet: use appWallet values (computed with input order preserved)
      if (!appWallet.dRepId || !appWallet.scriptCbor) {
        throw new Error("DRep ID or script not found for legacy wallet");
      }
      dRepId = appWallet.dRepId;
      drepCbor = appWallet.scriptCbor; // Use payment script CBOR for legacy wallets
      scriptCbor = appWallet.scriptCbor;
      changeAddress = appWallet.address;
    }
    
    if (!scriptCbor || !changeAddress) {
      throw new Error("Script or change address not found");
    }
    try {
      const { anchorUrl, anchorJson } = await createAnchor();
      const anchorDataHash = hashDrepAnchor(anchorJson);

      const selectedUtxos: UTxO[] = manualUtxos;

      if (selectedUtxos.length === 0) {
        setLoading(false);
        return;
      }

      applyDRepCert(txBuilder, {
        action: "update",
        dRepId,
        drepCbor,
        scriptCbor,
        changeAddress,
        utxos: selectedUtxos,
        anchor: { anchorUrl, anchorDataHash },
      });

      await newTransaction({
        txBuilder,
        description: "DRep update",
        toastMessage: "DRep update transaction has been created",
      });
      if (onClose) {
        onClose();
      } else {
        router.push(`/wallets/${appWallet.id}/governance`);
      }
    } catch (e) {
      console.error(e);
      // Previously swallowed: a failed metadata pin or tx build left the form
      // looking as if nothing had happened.
      toast({
        title: "Update Failed",
        description: getFriendlyError(e),
        variant: "destructive",
        duration: 10000,
      });
    }
    setLoading(false);
  }

  return (
    <div className={`w-full max-w-4xl mx-auto ${onClose ? '' : 'px-3 sm:px-4 md:px-6'}`}>
      {!onClose && (
        <div className="mb-4 sm:mb-6">
          <h1 className="text-xl sm:text-2xl font-semibold flex items-center gap-2">
            <Minus className="h-5 w-5 sm:h-6 sm:w-6 flex-shrink-0" />
            <span>Update DRep</span>
          </h1>
        </div>
      )}
      <ProxyModeNotice mode={proxyMode} className="mb-4" />
      {appWallet && (
        <DRepForm
          _imageUrl={""}
          _imageSha256={""}
          setImageSha256={(value: string) =>
            setFormState((prev) => ({ ...prev, imageSha256: value }))
          }
          {...formState}
          setGivenName={(value: string) =>
            setFormState((prev) => ({ ...prev, givenName: value }))
          }
          setBio={(value: string) =>
            setFormState((prev) => ({ ...prev, bio: value }))
          }
          setMotivations={(value: string) =>
            setFormState((prev) => ({ ...prev, motivations: value }))
          }
          setObjectives={(value: string) =>
            setFormState((prev) => ({ ...prev, objectives: value }))
          }
          setQualifications={(value: string) =>
            setFormState((prev) => ({ ...prev, qualifications: value }))
          }
          setEmail={(value: string) =>
            setFormState((prev) => ({ ...prev, email: value }))
          }
          setImageUrl={(value: string) =>
            setFormState((prev) => ({ ...prev, imageUrl: value }))
          }
          setLinks={(value: string[]) =>
            setFormState((prev) => ({ ...prev, links: value }))
          }
          setIdentities={(value: string[]) =>
            setFormState((prev) => ({ ...prev, identities: value }))
          }
          appWallet={appWallet}
          network={network}
          manualUtxos={manualUtxos}
          setManualUtxos={setManualUtxos}
          setManualSelected={() => {
            // This function is intentionally left empty.
          }}
          loading={loading}
          onSubmit={hasValidProxy ? updateProxyDrep : updateDrep}
          mode="update"
          isProxyMode={hasValidProxy}
        />
      )}
    </div>
  );
}
