import { isBlockfrostNotFound } from "@/utils/blockfrost-not-found";

export type DrepStatus = {
  /** Registered as a DRep on chain right now (a registration not since retired). */
  active: boolean;
};

type DrepProvider = {
  get: (url: string) => Promise<unknown>;
};

/** Registration survives inactivity. Only a confirmed miss means no record. */
export async function fetchDrepStatus(
  provider: DrepProvider,
  dRepId: string,
): Promise<DrepStatus> {
  try {
    const data = (await provider.get(`/governance/dreps/${dRepId.trim()}`)) as {
      drep_status?: string;
      active?: boolean;
    } | null;
    return {
      active:
        data?.drep_status !== undefined
          ? data.drep_status === "registered"
          : data?.active === true,
    };
  } catch (error) {
    if (isNotFound(error)) return { active: false };
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  // Accept Koios status codes and legacy provider error shapes.
  return (
    isBlockfrostNotFound(error) ||
    (error instanceof Error && error.message.includes("404"))
  );
}
