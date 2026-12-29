import type { NextApiRequest, NextApiResponse } from "next";
import { addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit, enforceBodySize } from "@/lib/security/requestGuards";

export function allowKoiosRequest(
  req: NextApiRequest,
  res: NextApiResponse,
  keySuffix: string,
  maxBytes: number,
  maxRequests: number,
) {
  addCorsCacheBustingHeaders(res);
  const origin = req.headers.origin,
    site = req.headers["sec-fetch-site"];
  if (
    (site && site !== "same-origin" && site !== "none") ||
    (origin &&
      origin !== `https://${req.headers.host}` &&
      origin !== `http://${req.headers.host}`)
  ) {
    res.status(403).json({ error: "Origin not allowed" });
    return false;
  }
  if (req.method === "OPTIONS") {
    res.status(200).end();
    return false;
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.status(405).json({ error: "Method not allowed" });
    return false;
  }
  if (!applyRateLimit(req, res, { keySuffix, maxRequests })) return false;
  if (
    req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    res.status(415).json({ error: "Expected application/json" });
    return false;
  }
  return enforceBodySize(req, res, maxBytes);
}
