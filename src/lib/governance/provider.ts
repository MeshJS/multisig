import { getProvider } from "@/utils/get-provider";

/** One reader per network and request or reminder scan. */
export function getGovernanceProvider(network: string) {
  if (network !== "0" && network !== "1") throw new Error("Invalid network");
  return getProvider(Number(network));
}
