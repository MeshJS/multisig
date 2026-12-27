import type { NextApiRequest, NextApiResponse } from "next";
import { addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit, enforceBodySize } from "@/lib/security/requestGuards";
import { KoiosError, readRequest } from "@/lib/koios/contracts";
import { readKoios } from "@/lib/server/koios/reader";

// Only typed, single-address or single-transaction reads. No upstream URLs,
// filters, arbitrary RPC, evaluation or submission on this route.
export const config = { api: { bodyParser: { sizeLimit: "2kb" } } };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  addCorsCacheBustingHeaders(res);
  // This internal route is same-origin even when the public API allows CORS.
  const origin = req.headers.origin;
  const site = req.headers["sec-fetch-site"];
  if (
    (site && site !== "same-origin" && site !== "none") ||
    (origin &&
      origin !== `https://${req.headers.host}` &&
      origin !== `http://${req.headers.host}`)
  ) {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!applyRateLimit(req, res, { keySuffix: "koios-read", maxRequests: 300 }))
    return;
  if (
    req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    return res.status(415).json({ error: "Expected application/json" });
  }
  if (!enforceBodySize(req, res, 2048)) return;
  const request = readRequest.safeParse(req.body);
  if (!request.success)
    return res.status(400).json({ error: "Invalid chain read" });
  try {
    const rows = await readKoios(request.data);
    return res.status(200).json(rows);
  } catch (error) {
    if (error instanceof KoiosError) {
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
