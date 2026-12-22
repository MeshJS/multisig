import { api } from "@/utils/api";

// The account record can exist before the wallet session has been authorised.
// Observe the layout's session check so re-authorising also enables profile reads.
export default function useMyProfile(activeAddress: string | undefined) {
  const address = activeAddress ?? "";
  const session = api.auth.getWalletSession.useQuery(
    { address },
    { enabled: !!address, staleTime: 30_000, retry: false },
  );
  const authorized =
    !!address && !!session.data?.authorized && !session.isError;
  const profile = api.profile.getMine.useQuery(
    { activeAddress: address },
    { enabled: authorized, retry: false, staleTime: 30_000 },
  );

  return {
    profile: authorized && !profile.isError ? profile.data : undefined,
    loading: session.isLoading || (authorized && profile.isLoading),
    retry: authorized ? profile.refetch : session.refetch,
  };
}
