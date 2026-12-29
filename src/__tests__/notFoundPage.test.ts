import React from "react";
import ReactDOMServer from "react-dom/server";

import * as notFoundModule from "@/pages/404";
import { getRouteSeo } from "@/lib/seo";
import { isLightHref, isLightRoute } from "@/lib/wallet-runtime";

/**
 * Unknown URLs are mostly scanner traffic. These pin that they get a static,
 * no-index page that still helps the occasional human who mistyped a link.
 */
describe("404 page", () => {
  const NotFoundPage = notFoundModule.default;
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(NotFoundPage),
  );

  it("has no data fetching, so Next generates it once at build time", () => {
    // Any of these would turn /404 back into a server render per request.
    const mod = notFoundModule as Record<string, unknown>;
    expect(mod.getServerSideProps).toBeUndefined();
    expect(mod.getStaticProps).toBeUndefined();
    expect((NotFoundPage as { getInitialProps?: unknown }).getInitialProps)
      .toBeUndefined();
  });

  it("names the problem in its one heading", () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Page not found<\/h1>/);
  });

  it("links home and only to pages that do not load the wallet runtime", () => {
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs).toContain("/");
    expect(hrefs.length).toBeGreaterThan(1);
    // Next prefetches in-view links; a wallet route here would download the
    // Cardano stack on a page every scanner hits.
    for (const href of hrefs) expect([href, isLightHref(href)]).toEqual([href, true]);
  });

  it("is a light route, so it never waits on the wallet runtime", () => {
    expect(isLightRoute("/404")).toBe(true);
  });
});

describe("error page metadata", () => {
  it.each(["/404", "/500", "/_error"])(
    "%s is no-indexed and does not borrow the homepage title",
    (route) => {
      const seo = getRouteSeo(route);
      expect(seo.noindex).toBe(true);
      expect(seo.title).not.toBe(getRouteSeo("/").title);
    },
  );

  it("titles the 404 for what it is", () => {
    expect(getRouteSeo("/404").title).toMatch(/^Page Not Found · /);
  });
});
