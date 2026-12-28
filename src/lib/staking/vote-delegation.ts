import { isKoiosNotFound } from "@/lib/koios/contracts";

type AccountProvider = {
  get: (url: string) => Promise<unknown>;
};

/**
 * Registration and current vote delegation of the wallet's stake credential.
 *
 * Reads the same account record the staking page reads
 * for its "already delegated" check, so the v1 builder and the UI agree on
 * whether a pool delegation needs a vote delegation paired with it. Only a
 * registered (`active`) account counts: deregistration clears the ledger's
 * vote delegation, and a stale `drep_id` on an inactive record must not stop
 * a new delegation from getting its DRep.
 *
 * A 404 means the account has never appeared on chain, so there is no
 * delegation to keep. Any other failure is rethrown: the caller is deciding
 * whether to overwrite a governance choice, and must not guess "none" when
 * the lookup itself failed.
 */
export async function fetchVoteDelegationStatus(
  provider: AccountProvider,
  rewardAddress: string,
) {
  try {
    const data = (await provider.get(`/accounts/${rewardAddress.trim()}`)) as
      { active?: boolean; drep_id?: string | null } | null | undefined;
    const registered = data?.active === true;
    const id = data?.drep_id;
    return {
      registered,
      dRepId: registered && typeof id === "string" && id ? id : null,
    };
  } catch (error) {
    if (isKoiosNotFound(error)) return { registered: false, dRepId: null };
    throw error;
  }
}

export async function fetchVoteDelegation(
  provider: AccountProvider,
  rewardAddress: string,
): Promise<string | null> {
  return (await fetchVoteDelegationStatus(provider, rewardAddress)).dRepId;
}
