import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  /**
   * Specify your server-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars.
   */
  server: {
    DATABASE_URL: z.string().url(),
    DIRECT_URL: z.string().url().optional(),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PINATA_JWT: z.string(),
    GITHUB_TOKEN: z.string().optional(),
    JWT_SECRET: z.string().min(32),
    /**
     * Ed25519 private key (base64 PKCS#8) used to attest document versions.
     *
     * Optional on purpose: with it unset, versions are simply not attested and
     * every other part of Document Sign-Off behaves identically. This key is a
     * NOTARY, never an approver — it timestamps and orders versions and can
     * neither approve a document nor authorise a transaction. Generate one with
     * `node scripts/generate-attestation-key.mjs`.
     */
    DOCUMENT_ATTESTATION_KEY: z.string().optional(),
    /**
     * JSON map of `{ keyId: publicKeySpkiHex }` for keys that have been rotated
     * out. Attestations they signed must keep verifying, so retiring a key means
     * moving its public half here rather than deleting it.
     */
    DOCUMENT_ATTESTATION_PRIOR_PUBLIC_KEYS: z.string().optional(),
    BLOCKFROST_API_KEY_PREPROD: z.string().optional(),
    KOIOS_TOKEN_PREPROD: z.string().optional(),
    KOIOS_TOKEN_MAINNET: z.string().optional(),
    BLOCKFROST_API_KEY_MAINNET: z.string().optional(),
    /**
     * Base URL for the Ekklesia / Intersect Hydra voting API that the
     * `/api/ekklesia/*` proxy forwards to. Defaults to the Intersect mainnet
     * instance. Browser-direct calls are blocked by CORS, so all Ekklesia
     * traffic must go through the server proxy.
     */
    EKKLESIA_API_BASE: z
      .string()
      .url()
      .default("https://intersect.ekklesia.vote/api"),
    /**
     * Comma-separated list of hostnames the OG metadata fetcher (`/api/v1/og`)
     * is allowed to talk to. Defaults to a small allow-list when unset; set to
     * "*" to allow any public hostname (still SSRF-guarded against private ranges).
     */
    OG_ALLOWED_HOSTS: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().optional(),
    EMAIL_REPLY_TO: z.string().email().optional(),
    NOTIFICATION_LINK_BASE_URL: z.string().url().optional(),
    NOTIFICATION_DRAIN_SECRET: z.string().optional(),
    NOTIFICATIONS_EMAIL_ENABLED: z.enum(["true", "false"]).default("false"),
    /**
     * Canonical origin of the OAuth 2.1 authorization server that protects the
     * MCP endpoint (`/api/mcp`). Issued tokens carry this as `iss`, and the
     * RFC 9728 / RFC 8414 discovery documents are built from it.
     *
     * Falls back to NEXT_PUBLIC_SITE_URL. Set it only when the OAuth issuer must
     * differ from the public site origin. It is deliberately NOT derived from
     * the request Host header in production — a header-derived issuer would let
     * anyone who controls DNS publish metadata pointing at their own server.
     */
    OAUTH_ISSUER_URL: z.string().url().optional(),
    // NEXTAUTH_SECRET / NEXTAUTH_URL / DISCORD_* are intentionally commented.
    // NextAuth runs with PrismaAdapter only — no auth providers configured yet.
    // Uncomment and add to runtimeEnv below when adding an OAuth provider.
    // NEXTAUTH_SECRET:
    //   process.env.NODE_ENV === "production"
    //     ? z.string()
    //     : z.string().optional(),
    // NEXTAUTH_URL: z.preprocess(
    //   // This makes Vercel deployments not fail if you don't set NEXTAUTH_URL
    //   // Since NextAuth.js automatically uses the VERCEL_URL if present.
    //   (str) => process.env.VERCEL_URL ?? str,
    //   // VERCEL_URL doesn't include `https` so it cant be validated as a URL
    //   process.env.VERCEL ? z.string() : z.string().url()
    // ),
    // DISCORD_CLIENT_ID: z.string(),
    // DISCORD_CLIENT_SECRET: z.string(),
  },

  /**
   * Specify your client-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars. To expose them to the client, prefix them with
   * `NEXT_PUBLIC_`.
   */
  client: {
    NEXT_PUBLIC_BLOCKFROST_API_KEY_MAINNET: z.string().optional(),
    NEXT_PUBLIC_BLOCKFROST_API_KEY_PREPROD: z.string().optional(),
    NEXT_PUBLIC_UTXOS_PROJECT_ID: z.string().optional(),
    NEXT_PUBLIC_NETWORK_ID: z.string().default("0"),
    /**
     * Canonical public origin of the deployment. Used for SEO: canonical tags,
     * Open Graph / Twitter URLs, robots.txt and the sitemap. Defaults to the
     * production domain; override per-environment (e.g. preview deployments).
     */
    NEXT_PUBLIC_SITE_URL: z
      .string()
      .url()
      .default("https://multisig.meshjs.dev"),
    /** Umami analytics: website ID from your Umami dashboard (cloud or self-hosted) */
    NEXT_PUBLIC_UMAMI_WEBSITE_ID: z.string().optional(),
    /** Umami script URL; default is Umami Cloud. Use your self-hosted URL if needed. */
    NEXT_PUBLIC_UMAMI_SCRIPT_URL: z.string().url().optional(),
    /**
     * Dedicated Pinata IPFS gateway origin (e.g. https://<id>.mypinata.cloud
     * or a bare host like <id>.mypinata.cloud). IPFS reads resolve through
     * /api/ipfs/resolve, which tries this gateway first (our pinned content)
     * before falling back to public gateways, and new uploads return a URL on
     * this gateway instead of the flaky ipfs.io. A missing scheme is normalised
     * to https:// in code, so a bare hostname is accepted here.
     */
    NEXT_PUBLIC_PINATA_GATEWAY_URL: z.string().optional(),
  },

  /**
   * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
   * middlewares) or client-side so we need to destruct manually.
   */
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
    NODE_ENV: process.env.NODE_ENV,
    // NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    // NEXTAUTH_URL: process.env.NEXTAUTH_URL,
    // DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
    // DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
    NEXT_PUBLIC_BLOCKFROST_API_KEY_MAINNET:
      process.env.NEXT_PUBLIC_BLOCKFROST_API_KEY_MAINNET,
    NEXT_PUBLIC_BLOCKFROST_API_KEY_PREPROD:
      process.env.NEXT_PUBLIC_BLOCKFROST_API_KEY_PREPROD,
    NEXT_PUBLIC_UTXOS_PROJECT_ID: process.env.NEXT_PUBLIC_UTXOS_PROJECT_ID,
    NEXT_PUBLIC_NETWORK_ID: process.env.NEXT_PUBLIC_NETWORK_ID ?? "0",
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_PINATA_GATEWAY_URL: process.env.NEXT_PUBLIC_PINATA_GATEWAY_URL,
    NEXT_PUBLIC_UMAMI_WEBSITE_ID: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID,
    NEXT_PUBLIC_UMAMI_SCRIPT_URL: process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL,
    PINATA_JWT: process.env.PINATA_JWT,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    JWT_SECRET: process.env.JWT_SECRET,
    DOCUMENT_ATTESTATION_KEY: process.env.DOCUMENT_ATTESTATION_KEY,
    DOCUMENT_ATTESTATION_PRIOR_PUBLIC_KEYS:
      process.env.DOCUMENT_ATTESTATION_PRIOR_PUBLIC_KEYS,
    BLOCKFROST_API_KEY_PREPROD: process.env.BLOCKFROST_API_KEY_PREPROD,
    KOIOS_TOKEN_PREPROD: process.env.KOIOS_TOKEN_PREPROD,
    KOIOS_TOKEN_MAINNET: process.env.KOIOS_TOKEN_MAINNET,
    BLOCKFROST_API_KEY_MAINNET: process.env.BLOCKFROST_API_KEY_MAINNET,
    EKKLESIA_API_BASE: process.env.EKKLESIA_API_BASE,
    OG_ALLOWED_HOSTS: process.env.OG_ALLOWED_HOSTS,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_REPLY_TO: process.env.EMAIL_REPLY_TO,
    NOTIFICATION_LINK_BASE_URL: process.env.NOTIFICATION_LINK_BASE_URL,
    NOTIFICATION_DRAIN_SECRET: process.env.NOTIFICATION_DRAIN_SECRET,
    NOTIFICATIONS_EMAIL_ENABLED:
      process.env.NOTIFICATIONS_EMAIL_ENABLED ?? "false",
    OAUTH_ISSUER_URL: process.env.OAUTH_ISSUER_URL,
  },
  /**
   * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially
   * useful for Docker builds.
   */
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  /**
   * Makes it so that empty strings are treated as undefined. `SOME_VAR: z.string()` and
   * `SOME_VAR=''` will throw an error.
   */
  emptyStringAsUndefined: true,
});
