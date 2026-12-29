const DAPP_ORIGINS = [
  "https://fluidtokens.com",
  "https://aquarium-qa.fluidtokens.com",
  "https://minswap-multisig-dev.fluidtokens.com",
] as const;

/** Resolve card metadata and images against the same exact HTTPS origins. */
export function dappUrl(input: string, base?: URL): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(input, base);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return null;
  }

  // The origin includes any non-default port. Only use the configured value
  // as the destination, even when the requested path starts with "//".
  const origin = DAPP_ORIGINS.find((allowed) => allowed === parsed.origin);
  if (!origin) return null;
  const target = new URL(origin);
  target.pathname = parsed.pathname;
  target.search = parsed.search;
  return target;
}
