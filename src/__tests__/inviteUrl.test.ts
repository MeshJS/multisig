import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

// The configured site URL is the production default unless a deployment sets
// NEXT_PUBLIC_SITE_URL; pin it so the tests do not depend on the runner's env.
jest.mock("@/env", () => ({
  env: { NEXT_PUBLIC_SITE_URL: "https://multisig.example" },
}));

import { currentOrigin, inviteUrlFor } from "@/utils/inviteUrl";
import { useInviteUrl } from "@/hooks/useInviteUrl";

/**
 * A NewWallet draft exists only in the database of the deployment it was
 * created on. Its invite link therefore has to name that deployment, not
 * production: a preprod or self-hosted invite shared as a multisig.meshjs.dev
 * link opens "wallet not found" for every invitee.
 */
describe("invite links", () => {
  const withWindowOrigin = (origin: string, run: () => void) => {
    const g = globalThis as { window?: unknown };
    g.window = { location: { origin } };
    try {
      run();
    } finally {
      delete g.window;
    }
  };

  it("use the browser's own origin when there is a window", () => {
    withWindowOrigin("https://preprod.multisig.example", () => {
      expect(currentOrigin()).toBe("https://preprod.multisig.example");
      expect(inviteUrlFor("abc-123")).toBe(
        "https://preprod.multisig.example/wallets/invite/abc-123",
      );
    });
  });

  it("fall back to the configured site URL without a window (API routes, SSR)", () => {
    expect(currentOrigin()).toBe("https://multisig.example");
    expect(inviteUrlFor("abc-123")).toBe(
      "https://multisig.example/wallets/invite/abc-123",
    );
  });

  it("take an explicit origin when one is given", () => {
    expect(inviteUrlFor("abc-123", "http://localhost:3000")).toBe(
      "http://localhost:3000/wallets/invite/abc-123",
    );
  });

  it("keep the wallet id inside one path segment", () => {
    expect(inviteUrlFor("a/b?c", "https://x.example")).toBe(
      "https://x.example/wallets/invite/a%2Fb%3Fc",
    );
  });

  it("render the configured site URL on the server, so hydration sees the same markup", () => {
    function Link({ id }: { id: string }) {
      return createElement("span", null, useInviteUrl(id));
    }
    // Even when a window-like global exists, a server render must answer with
    // the server snapshot: that is what the browser hydrates against.
    withWindowOrigin("https://preprod.multisig.example", () => {
      expect(renderToString(createElement(Link, { id: "abc-123" }))).toBe(
        "<span>https://multisig.example/wallets/invite/abc-123</span>",
      );
    });
  });

  it("are built only by inviteUrlFor in app code", () => {
    // An absolute invite link is either a hard-coded host or an interpolated
    // origin followed by the invite path. Relative router paths
    // (`/wallets/invite/${id}` for navigation) are fine and do not match.
    const absoluteInvite = /(https?:\/\/[^\s"'`]*|\})\/wallets\/invite\//;
    const allowed = new Set([
      // The helper itself.
      "src/utils/inviteUrl.ts",
      // Builds the link from the request's own Host, which is already the
      // deployment that holds the new draft.
      "src/pages/api/v1/wallet/transfer/import.ts",
    ]);
    const roots = ["src/components", "src/pages", "src/hooks", "src/lib", "src/utils", "src/server"];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const rel = path.relative(process.cwd(), full).split(path.sep).join("/");
          if (allowed.has(rel)) continue;
          const code = fs
            .readFileSync(full, "utf8")
            .split("\n")
            // Comments, placeholders and docs may show an example URL.
            .filter((line) => !/^\s*(\*|\/\/)/.test(line) && !/placeholder=/.test(line));
          if (code.some((line) => absoluteInvite.test(line))) offenders.push(rel);
        }
      }
    };
    roots.forEach((root) => walk(path.join(process.cwd(), root)));
    expect(offenders).toEqual([]);
  });
});
