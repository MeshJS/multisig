import type { NextApiRequest, NextApiResponse } from "next";
import { checkRateLimit, getClientIP } from "@/lib/security/rateLimit";
import { validateOrigin, validateUrlParameter } from "@/lib/security/validation";
import { dappUrl } from "@/lib/security/domains";
import { cappedFetch, CappedFetchError } from "@/lib/security/cappedFetch";
import { readIconHref, readMetaTags, readTitle } from "@/lib/html/metaTags";

const MAX_HTML_BYTES = 1024 * 1024;

/**
 * The card's fields, in the order of preference the dApp cards have always
 * used. Every lookup goes through the linear scanner in metaTags.ts: the
 * regexes this replaced (`<meta[^>]+property=…`, `<link[^>]+rel=…`) rescanned
 * to the end of the page from every unterminated opening, so a hostile 1 MiB
 * page cost tens of seconds of CPU per field on this public endpoint's event
 * loop.
 */
function readCard(html: string) {
  const meta = readMetaTags(html);
  // A key was matched as `property=` or `name=` alike; twitter:* only as name=.
  const either = (key: string) => meta.get(`property:${key}`) ?? meta.get(`name:${key}`);
  return {
    title: either("og:title") ?? meta.get("name:twitter:title") ?? readTitle(html) ?? null,
    description:
      either("og:description") ?? meta.get("name:twitter:description") ?? either("description") ?? null,
    image: either("og:image") ?? meta.get("name:twitter:image") ?? null,
    favicon: readIconHref(html) ?? null,
  };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Only allow GET requests
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  
  // Validate origin
  if (!validateOrigin(req)) {
    return res.status(403).json({ error: 'Forbidden origin' });
  }
  
  // Rate limiting (higher limits for development). The key is namespaced:
  // keyed on the bare IP, this counter was shared with /api/local/proxy and
  // /api/v1/import/summon, so the images of one landing-page load (3 cards,
  // up to 6 proxied images) used up most of these 10 and a reload within the
  // minute left two of the three dApp cards without metadata.
  const clientIP = getClientIP(req);
  const isDevelopment = process.env.NODE_ENV === 'development';
  const maxRequests = isDevelopment ? 100 : 10; // 100/min in dev, 10/min in prod
  if (!checkRateLimit(`${clientIP}:local/og`, maxRequests, 60 * 1000)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  
  const urlValidation = validateUrlParameter(req.query.url, "url");
  if (!urlValidation.isValid) {
    return res.status(400).json({ error: urlValidation.error });
  }

  try {
    // OG and icon tags live in <head>, so the first MiB is plenty; a bigger
    // page is read that far and no further rather than buffered whole.
    const { body, url: base } = await cappedFetch(urlValidation.url, {
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: 8000,
      overflow: "truncate",
      headers: { "user-agent": "Mozilla/5.0" },
    });
    const html = body.toString("utf-8");

    const { title, description, image: ogImageRaw, favicon: faviconRaw } = readCard(html);

    const resolvedImage = ogImageRaw ? dappUrl(ogImageRaw, base)?.href : null;
    const resolvedFavicon =
      (faviconRaw ? dappUrl(faviconRaw, base)?.href : null) ?? `${base.origin}/favicon.ico`;

    const proxiedImage = resolvedImage ? `/api/local/proxy?src=${encodeURIComponent(resolvedImage)}` : null;
    const proxiedFavicon = `/api/local/proxy?src=${encodeURIComponent(resolvedFavicon)}`;

    // Set cache headers for OG metadata (1 hour cache)
    res.setHeader(
      "Cache-Control",
      "public, s-maxage=3600, stale-while-revalidate=7200",
    );
    return res.status(200).json({
      title,
      description,
      image: proxiedImage,
      favicon: proxiedFavicon,
    });
  } catch (error) {
    // An upstream that misses the deadline is a gateway timeout, not a fault
    // of ours; reporting it as 500 made a slow dApp site look like our outage.
    if (error instanceof Error && error.name === "AbortError") {
      return res.status(504).json({ error: "Upstream timed out" });
    }
    if (error instanceof CappedFetchError) {
      if (error.reason === "destination") {
        return res.status(400).json({ error: error.message });
      }
      return res.status(502).json({ error: `Failed to fetch target: ${error.message}` });
    }
    return res.status(500).json({ error: "Unable to fetch OpenGraph data" });
  }
}
