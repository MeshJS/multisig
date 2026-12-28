import { isKoiosNotFound } from "@/lib/koios/contracts";

export type StakeAccountStatus = {
  /** Registered on chain right now (a registration not since undone). */
  active: boolean;
  poolId: string | null;
};

type AccountProvider = {
  get: (url: string) => Promise<unknown>;
};

type StakeAccountRecord = {
  active?: boolean;
  active_epoch?: number | null;
  pool_id?: string | null;
};

/**
 * Whether the reward address is registered on chain, and where it delegates.
 *
 * Only the current registration counts. A past active epoch can survive
 * deregistration. A failed lookup must stop a draft that needs this answer.
 */
export async function fetchStakeAccountStatus(
  provider: AccountProvider,
  rewardAddress: string,
): Promise<StakeAccountStatus> {
  try {
    const data = (await provider.get(`/accounts/${rewardAddress.trim()}`)) as
      | StakeAccountRecord
      | null
      | undefined;
    return { active: data?.active === true, poolId: data?.pool_id ?? null };
  } catch (error) {
    if (isKoiosNotFound(error)) return { active: false, poolId: null };
    throw error;
  }
}
