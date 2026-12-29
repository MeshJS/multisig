import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

// tRPC keys start with the procedure path, then the query input. Match the
// previous address only, so the incoming account's requests keep running.
export function clearAccountContacts(
  client: QueryClient,
  activeAddress: string,
) {
  const mutations = client.getMutationCache();
  for (const router of ["contact", "personalContact", "profile"]) {
    // Removing a query also cancels pending results for that query.
    client.removeQueries({
      queryKey: [[router], { input: { activeAddress } }],
    });
    for (const mutation of mutations.findAll({ mutationKey: [[router]] })) {
      const variables = mutation.state.variables;
      if (
        variables &&
        typeof variables === "object" &&
        "activeAddress" in variables &&
        variables.activeAddress === activeAddress
      ) {
        mutations.remove(mutation);
      }
    }
  }
}

export function useContactCache(activeAddress?: string) {
  const client = useQueryClient();

  useEffect(() => {
    if (!activeAddress) return;
    return () => clearAccountContacts(client, activeAddress);
  }, [client, activeAddress]);

  useEffect(
    () =>
      client.getMutationCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return;
        const path = event.mutation.options.mutationKey?.[0];
        if (!Array.isArray(path)) return;
        const [router, procedure] = path;
        if (router === "profile" || router === "personalContact") {
          void client.invalidateQueries({ queryKey: [[router]] });
        } else if (
          router === "wallet" &&
          procedure === "updateWalletVerifiedList"
        ) {
          void client.invalidateQueries({
            queryKey: [["profile", "forWallet"]],
          });
        }
      }),
    [client],
  );
}
