import { describe, expect, it } from "@jest/globals";
import React from "react";
import ReactDOMServer from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import {
  scrollableMarkdownBlocks,
  scrollableMarkdownCode,
  scrollableRegion,
} from "@/components/common/scrollable-blocks";
import McpGuide from "@/components/pages/docs/mcp-guide";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { buildBotSetupGuide } from "@/lib/botSetupGuide";
import BotSetupPage from "@/pages/bot-setup";

/**
 * Each case is an axe-core `scrollable-region-focusable` or `color-contrast`
 * violation that was live at phone width on a public page (/, /docs/mcp,
 * /roadmap, /bot-setup, /api-docs, /vault). A block that scrolls sideways and
 * holds nothing focusable cannot be scrolled from the keyboard, so these pin
 * the Tab stop on the scroller itself. (react-markdown is ESM-only, hence this
 * suite runs in the ESM project rather than next to publicPageA11y.)
 */

const render = (element: React.ReactElement) =>
  ReactDOMServer.renderToStaticMarkup(element);

const openingTags = (html: string, tag: string): string[] =>
  html.match(new RegExp(`<${tag}\\b[^>]*>`, "g")) ?? [];

const expectScrollable = (tag: string) => {
  expect(tag).toContain('tabindex="0"');
  expect(tag).toContain("focus-visible:ring-2");
};

describe("markdown code blocks and scrolling tables (/bot-setup)", () => {
  const html = render(
    React.createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm], components: scrollableMarkdownBlocks },
      "```json\n{ \"a\": 1 }\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
    ),
  );

  it("makes every pre and table a keyboard-reachable scroller", () => {
    const blocks = [...openingTags(html, "pre"), ...openingTags(html, "table")];
    expect(blocks).toHaveLength(2);
    blocks.forEach(expectScrollable);
  });

  it("does not leak react-markdown's hast node onto the DOM", () => {
    expect(html).not.toMatch(/\bnode=/);
  });

  it("leaves inline code and ordinary text alone", () => {
    const inline = render(
      React.createElement(
        ReactMarkdown,
        { components: scrollableMarkdownBlocks },
        "Call `POST /api/v1/botAuth` first.",
      ),
    );
    expect(inline).not.toContain("tabindex");
  });
});

describe("markdown where tables do not scroll (/blog/[slug], /vault)", () => {
  const html = render(
    React.createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm], components: scrollableMarkdownCode },
      "```\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
    ),
  );

  it("makes the code block a Tab stop", () => {
    openingTags(html, "pre").forEach(expectScrollable);
  });

  it("adds no Tab stop to a table that never scrolls", () => {
    expect(openingTags(html, "table")).toEqual(["<table>"]);
  });
});

describe("scrollableRegion", () => {
  it("lets the caller recolour the ring for a dark surface", () => {
    // The landing page's config sample sits on a zinc-950 card, where the
    // default near-black ring would be invisible in light mode.
    const { className } = scrollableRegion("focus-visible:ring-zinc-400");
    expect(className).toContain("focus-visible:ring-zinc-400");
    expect(className).not.toContain("focus-visible:ring-ring");
  });
});

describe("/bot-setup", () => {
  const html = render(
    React.createElement(BotSetupPage, { markdown: buildBotSetupGuide() }),
  );

  it("renders the real guide's code samples and tables as Tab stops", () => {
    const blocks = [...openingTags(html, "pre"), ...openingTags(html, "table")];
    // The guide is full of JSON request/response samples; if this drops to
    // zero the override is no longer wired in, not the guide got shorter.
    expect(blocks.length).toBeGreaterThan(3);
    blocks.forEach(expectScrollable);
  });
});

describe("/docs/mcp", () => {
  const html = render(React.createElement(McpGuide));

  it("makes the client-config sample a Tab stop", () => {
    const pres = openingTags(html, "pre");
    expect(pres.length).toBeGreaterThan(0);
    pres.forEach(expectScrollable);
  });

  it("gives command and tool-name chips full-contrast text", () => {
    // muted-foreground on bg-muted measured 4.39:1 at 12px, under AA's 4.5.
    // Inline chips only; the block-level endpoint sits in foreground text.
    const chips = openingTags(html, "code").filter(
      (tag) => tag.includes("bg-muted") && tag.includes("px-1"),
    );
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip).toContain("text-foreground");
    }
  });
});

describe("Table containerProps", () => {
  const table = (containerProps?: React.HTMLAttributes<HTMLDivElement>) =>
    render(
      React.createElement(
        Table,
        { containerProps },
        React.createElement(
          TableBody,
          null,
          React.createElement(
            TableRow,
            null,
            React.createElement(TableCell, null, "x"),
          ),
        ),
      ),
    );

  it("adds no Tab stop by default — wallet tables hold their own buttons", () => {
    const wrapper = openingTags(table(), "div")[0];
    expect(wrapper).toBe('<div class="relative w-full overflow-auto">');
  });

  it("passes props to the scrolling wrapper and keeps its overflow class", () => {
    const wrapper = openingTags(
      table({ tabIndex: 0, className: "outline-none" }),
      "div",
    )[0];
    expect(wrapper).toContain('tabindex="0"');
    expect(wrapper).toContain("relative w-full overflow-auto outline-none");
  });
});
