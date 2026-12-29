import type { NextApiRequest, NextApiResponse } from "next";
import { allowKoiosRequest } from "@/lib/server/koios/guards";
import { parameters } from "@/lib/server/koios/parameters";
import { KoiosError } from "@/lib/koios/contracts";
import {
  transactionRequestSchema,
  LedgerRejection,
  SubmissionUnknown,
} from "@/lib/koios/transactions";

export const config = { api: { bodyParser: { sizeLimit: "256kb" } } };
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (!allowKoiosRequest(req, res, "koios-transaction", 262144, 60)) return;
  const parsed = transactionRequestSchema.safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: "Invalid transaction request" });
  const r = parsed.data;
  try {
    if (r.operation === "parameters")
      return res.status(200).json(await parameters(r.network));
    if (r.operation === "evaluate") {
      const { evaluate } = await import("@/lib/server/koios/evaluate");
      return res
        .status(200)
        .json(await evaluate(r.network, r.tx, r.utxos, r.txs));
    }
    const { submitOnce } = await import("@/lib/server/koios/submission");
    return res.status(202).json(await submitOnce(r.network, r.tx));
  } catch (error) {
    if (error instanceof SubmissionUnknown)
      return res
        .status(503)
        .json({ error: "Submission unconfirmed", hash: error.hash });
    if (error instanceof LedgerRejection)
      return res.status(422).json({ error: error.message });
    const status =
      error instanceof KoiosError && [429, 504].includes(error.status)
        ? error.status
        : 502;
    return res.status(status).json({ error: "Transaction operation failed" });
  }
}
