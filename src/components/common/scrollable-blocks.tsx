import type { Components } from "react-markdown";

import { cn } from "@/lib/utils";

/**
 * Code samples and tables on the public pages scroll sideways on a phone
 * (`overflow-x-auto`). A scroll container with nothing focusable inside it
 * cannot be scrolled from the keyboard at all, so its clipped text is out of
 * reach for anyone not using a pointer — axe's `scrollable-region-focusable`
 * (WCAG 2.1.1). Making the container itself a Tab stop is the standard fix;
 * the ring shows where focus went, since the element has no focus style of
 * its own.
 */
export const SCROLLABLE_FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Props for any element that scrolls on its own and holds no focusable
 * content. The caller's classes go last so it can recolour the ring, e.g. on
 * a dark card where the default near-black ring would vanish.
 */
export const scrollableRegion = (className?: string) => ({
  tabIndex: 0,
  className: cn(SCROLLABLE_FOCUS, className),
});

/**
 * react-markdown override for prose that styles `pre` as its own scroll
 * container (the blog, the vault). `node` is the hast node react-markdown
 * passes along; it must not reach the DOM.
 */
export const scrollableMarkdownCode: Components = {
  pre: ({ node: _node, className, ...props }) => (
    <pre {...props} {...scrollableRegion(className)} />
  ),
};

/**
 * Also makes `table` a Tab stop — only for prose that styles tables as
 * scrollers (`[&_table]:block [&_table]:overflow-x-auto`, as /bot-setup
 * does). Elsewhere a table never scrolls, and the Tab stop would be noise.
 */
export const scrollableMarkdownBlocks: Components = {
  ...scrollableMarkdownCode,
  table: ({ node: _node, className, ...props }) => (
    <table {...props} {...scrollableRegion(className)} />
  ),
};
