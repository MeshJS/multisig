import { LogOut } from "lucide-react";
import {
  clearClientWalletState,
  reloadHomeAfterLogout,
} from "@/lib/auth/clearClientWalletState";
import { useWallet } from "@meshsdk/react";
import { useUserStore } from "@/lib/zustand/user";
import useUTXOS from "@/hooks/useUTXOS";

interface LogoutWrapperProps {
  mode: "button" | "menu-item";
  onAction?: () => void;
}

export default function LogoutWrapper({ mode, onAction }: LogoutWrapperProps) {
  const { connected, disconnect } = useWallet();
  const { isEnabled: isUtxosEnabled, disable: disableUtxos } = useUTXOS();
  const setPastWallet = useUserStore((state) => state.setPastWallet);
  const setPastUtxosEnabled = useUserStore((state) => state.setPastUtxosEnabled);

  async function handleLogout() {
    try {
      await fetch("/api/auth/wallet-session", { method: "DELETE" });
    } catch (error) {
      console.error("[Logout] Failed to clear wallet session cookie:", error);
    }

    // Disconnect regular wallet if connected
    if (connected) {
      disconnect();
    }
    
    // Disconnect UTXOS wallet if enabled with cleanup
    if (isUtxosEnabled) {
      try {
        await disableUtxos();
        setPastUtxosEnabled(false);
      } catch (error) {
        console.error("[Logout] Error disabling UTXOS wallet:", error);
      }
    }
    
    setPastWallet(undefined);
    setPastUtxosEnabled(false);
    clearClientWalletState();
    if (onAction) onAction();
    reloadHomeAfterLogout();
  }

  // For now, only menu-item mode is implemented
  if (mode === "menu-item") {
    return (
      <div 
        className="flex items-center gap-2 cursor-pointer"
        onClick={handleLogout}
      >
        <LogOut className="h-4 w-4" />
        <span>Logout</span>
      </div>
    );
  }

  return null;
}