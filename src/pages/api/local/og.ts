import type { NextApiRequest, NextApiResponse } from "next";
import { checkRateLimit, getClientIP } from "@/lib/security/rateLimit";
import { validateOrigin, validateUrlParameter } from "@/lib/security/validation";
import { dappUrl } from "@/lib/security/domains";
import { cappedFetch, CappedFetchError } from "@/lib/security/cappedFetch";

const MAX_HTML_BYTES = 1024 * 1024;

function extractMeta(html: string, property: string): string | null {
  const propRegex = new RegExp(`<meta[^>]+property=["']${property}["'][^>]*content=["']([^"']+)["'][^>]*>`, "i");
  const nameRegex = new RegExp(`<meta[^>]+name=["']${property}["'][^>]*content=["']([^"']+)["'][^>]*>`, "i");
  const propMatch = propRegex.exec(html);
  if (propMatch?.[1]) return propMatch[1];
  const nameMatch = nameRegex.exec(html);
  if (nameMatch?.[1]) return nameMatch[1];
  return null;
}

function extractTwitterMeta(html: string, property: string): string | null {
  const twitterRegex = new RegExp(`<meta[^>]+name=["']twitter:${property}["'][^>]*content=["']([^"']+)["'][^>]*>`, "i");
  const match = twitterRegex.exec(html);
  return match?.[1] ?? null;
}

function extractLink(html: string, rel: string): string | null {
  const regex = new RegExp(`<link[^>]+rel=["'][^"']*${rel}[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>`, "i");
  const match = regex.exec(html);
  return match?.[1] ?? null;
}

function extractTitle(html: string): string | null {
  const ogTitle = extractMeta(html, "og:title");
  if (ogTitle) return ogTitle;
  const twitterTitle = extractTwitterMeta(html, "title");
  if (twitterTitle) return twitterTitle;
  const titleRegex = /<title[^>]*>([^<]+)<\/title>/i;
  const titleMatch = titleRegex.exec(html);
  return titleMatch?.[1] ?? null;
}

function extractDescription(html: string): string | null {
  const ogDesc = extractMeta(html, "og:description");
  if (ogDesc) return ogDesc;
  const twitterDesc = extractTwitterMeta(html, "description");
  if (twitterDesc) return twitterDesc;
  const metaDesc = extractMeta(html, "description");
  return metaDesc;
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

    const ogImageRaw = extractMeta(html, "og:image") ?? extractTwitterMeta(html, "image");
    const faviconRaw =
      extractLink(html, "icon") ?? extractLink(html, "shortcut icon") ?? extractLink(html, "apple-touch-icon");

    const title = extractTitle(html);
    const description = extractDescription(html);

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
      title: title ?? null,
      description: description ?? null,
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
