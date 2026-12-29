import type { NextApiRequest, NextApiResponse } from "next";
import { env } from "@/env";
import {
  EKKLESIA_UPSTREAM_TIMEOUT_MS,
  EkklesiaResponseTooLargeError,
  MAX_EKKLESIA_RESPONSE_BYTES,
  MAX_EKKLESIA_SET_COOKIES,
  buildUpstreamUrl,
  readTextCapped,
  rewriteSetCookie,
  upstreamCookieHeader,
} from "@/lib/ekklesia/proxy";
import { applyRateLimit } from "@/lib/security/requestGuards";

/**
 * Requests per IP per minute. The route needs no account and relays every
 * method to Ekklesia from our server, so an uncapped client could get our
 * egress IP throttled or blocked by Ekklesia for every user. A Hydra budget
 * vote is a session login, a ballot read and a submit — a few calls — so
 * 120/min leaves ample room for retries and reloads. Per-instance and in
 * memory, like the other route limits: a brake, not a hard guarantee.
 */
export const EKKLESIA_PROXY_RATE_LIMIT = 120;

/**
 * Transparent proxy to the Ekklesia / Intersect Hydra voting API.
 *
 * Ekklesia's CORS only allows its own origin, so the browser cannot call it
 * directly. This route forwards `/api/ekklesia/<path>` → `${EKKLESIA_API_BASE}/<path>`,
 * passing the request body, the `Authorization: Bearer` header, and Ekklesia's
 * own cookies in both directions (Ekklesia issues a JWT as a cookie on
 * `PUT /session`). Those cookies are namespaced on our origin so the app's own
 * session cookies are never forwarded — see src/lib/ekklesia/proxy.ts.
 *
 * See src/lib/ekklesia/SPEC.md for the reverse-engineered API.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (
    !applyRateLimit(req, res, {
      keySuffix: "ekklesia-proxy",
      maxRequests: EKKLESIA_PROXY_RATE_LIMIT,
    })
  ) {
    return;
  }

  const raw = req.query.path;
  const segments = Array.isArray(raw) ? raw : raw ? [raw] : [];

  // Preserve the original query string (minus the catch-all `path` param).
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(req.query)) {
    if (key === "path") continue;
    if (Array.isArray(value)) value.forEach((v) => search.append(key, v));
    else if (value !== undefined) search.append(key, value);
  }
  const url = buildUpstreamUrl(env.EKKLESIA_API_BASE, segments, search);
  if (!url) {
    return res.status(400).json({ error: "Invalid Ekklesia path" });
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (typeof req.headers.authorization === "string") {
    headers.Authorization = req.headers.authorization;
  }
  const cookie = upstreamCookieHeader(req.headers.cookie);
  if (cookie) headers.Cookie = cookie;

  const hasBody = req.method !== "GET" && req.method !== "HEAD";

  const controller = new AbortController();
  // The deadline covers the body too: clearing it once headers arrive would
  // let an upstream that trickles its body hold the function open anyway.
  const timer = setTimeout(() => controller.abort(), EKKLESIA_UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(url.toString(), {
      method: req.method,
      headers,
      body: hasBody ? JSON.stringify(req.body ?? {}) : undefined,
      signal: controller.signal,
    });

    // Read the body before touching our response, so a failed read answers
    // with a clean 502/504 and never with Ekklesia's cookies already attached.
    const text = await readTextCapped(upstream, MAX_EKKLESIA_RESPONSE_BYTES);

    // Pass Ekklesia's Set-Cookie (the session JWT) to the browser, namespaced
    // and scoped to this proxy so it can neither shadow nor read our cookies.
    const setCookie = (upstream.headers.getSetCookie?.() ?? [])
      .slice(0, MAX_EKKLESIA_SET_COOKIES)
      .map(rewriteSetCookie)
      .filter((c): c is string => c !== null);
    if (setCookie.length > 0) res.setHeader("Set-Cookie", setCookie);

    res.status(upstream.status);
    const contentType = upstream.headers.get("content-type");
    if (contentType) res.setHeader("Content-Type", contentType);
    res.send(text);
  } catch (error) {
    // The cause stays in our logs. It used to be echoed to the caller, which
    // told anyone probing the route about our network path to Ekklesia.
    console.error("Ekklesia proxy error:", error);
    if (controller.signal.aborted) {
      res.status(504).json({ error: "Ekklesia did not respond in time" });
    } else if (error instanceof EkklesiaResponseTooLargeError) {
      res.status(502).json({ error: "Ekklesia response too large" });
    } else {
      res.status(502).json({ error: "Ekklesia proxy failed" });
    }
  } finally {
    clearTimeout(timer);
  }
}
