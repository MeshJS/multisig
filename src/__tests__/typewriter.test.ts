import { describe, expect, it } from "@jest/globals";
import React from "react";
import ReactDOMServer from "react-dom/server";

import { Typewriter } from "@/components/ui/typewriter";

/**
 * The homepage hero types agent prompts into a box above every other section.
 * At phone widths a long prompt wraps onto an extra line, and before the
 * reserve existed the box grew and shrank with it — moving the page under a
 * reader who had just been scrolled to /about#developers-and-bots. Layout is
 * measured in the browser (e2e/tests/learn-help.spec.ts); this pins the markup
 * that makes it hold still, from the server render onwards.
 */

const PHRASES = [
  "short",
  "a much longer phrase that wraps onto another line on a phone",
];

const html = ReactDOMServer.renderToStaticMarkup(
  React.createElement(Typewriter, { phrases: PHRASES, className: "text-zinc-100" }),
);

const openingTags = (attr: string): string[] =>
  html.match(new RegExp(`<span\\b[^>]*\\b${attr}=""[^>]*>`, "g")) ?? [];

const classes = (tag: string): string[] =>
  /\bclass="([^"]*)"/.exec(tag)?.[1]?.split(/\s+/) ?? [];

describe("Typewriter reserves the height of its longest phrase", () => {
  it("lays out every phrase, in full, before any typing has happened", () => {
    for (const phrase of PHRASES) expect(html).toContain(`>${phrase}<`);
  });

  it("keeps the reserved phrases invisible and out of the accessibility tree", () => {
    const reserves = openingTags("data-typewriter-reserve");
    expect(reserves).toHaveLength(PHRASES.length);
    for (const tag of reserves) {
      expect(classes(tag)).toContain("invisible");
      expect(tag).toContain('aria-hidden="true"');
    }
  });

  it("stacks the typed text and the reserves in one grid cell, wrapping alike", () => {
    const [typed] = openingTags("data-typewriter-text");
    expect(typed).toBeDefined();
    const cells = [typed!, ...openingTags("data-typewriter-reserve")];
    for (const tag of cells) {
      expect(classes(tag)).toEqual(
        expect.arrayContaining([
          "col-start-1",
          "row-start-1",
          "whitespace-pre-wrap",
          "break-words",
        ]),
      );
    }
    expect(html).toMatch(/^<span class="[^"]*\binline-grid\b[^"]*\btext-zinc-100\b/);
  });

  it("starts the visible text empty so the server and first client paint agree", () => {
    expect(html).toMatch(/data-typewriter-text=""[^>]*><span aria-hidden="true"/);
  });

  it("only animates the caret the reader sees", () => {
    expect(html.match(/animate-pulse/g)).toHaveLength(1);
    const typedAt = html.indexOf("data-typewriter-text");
    expect(html.indexOf("animate-pulse")).toBeGreaterThan(typedAt);
  });
});
