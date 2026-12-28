import type { NextApiRequest, NextApiResponse } from "next";
import { allowKoiosRequest } from "@/lib/server/koios/guards";
import { KoiosError, readRequest } from "@/lib/koios/contracts";
import { walletRequest } from "@/lib/koios/wallet";
import { readWallet } from "@/lib/server/koios/wallet";
import { governanceRequest } from "@/lib/koios/governance";
import { readGovernance } from "@/lib/server/koios/governance";
import { readKoios } from "@/lib/server/koios/reader";

// Only validated wallet, governance and chain reads. No upstream URLs,
// filters, arbitrary RPC, evaluation or submission on this route.
export const config = { api: { bodyParser: { sizeLimit: "2kb" } } };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (!allowKoiosRequest(req, res, "koios-read", 2048, 300)) return;
  const request = readRequest.or(walletRequest).safeParse(req.body);
  try {
    if (!request.success) {
      const governance = governanceRequest.safeParse(req.body);
      if (!governance.success)
        return res.status(400).json({ error: "Invalid chain read" });
      return res.status(200).json(await readGovernance(governance.data));
    }
    const r = request.data;
    const rows =
      r.operation === "addressUTxOs" || r.operation === "txOutputs"
        ? await readKoios(r)
        : await readWallet(r);
    return res.status(200).json(rows);
  } catch (error) {
    if (error instanceof KoiosError) {
      if (error.status === 404)
        return res.status(404).json({ error: "Not found" });
      if (error.retryAfterMs !== undefined) {
        res.setHeader("Retry-After", Math.ceil(error.retryAfterMs / 1000));
      }
      if (error.status === 429 || error.status === 504) {
        return res
          .status(error.status)
          .json({ error: "Chain read temporarily unavailable" });
      }
    }
    return res.status(502).json({ error: "Chain read failed" });
  }
}
