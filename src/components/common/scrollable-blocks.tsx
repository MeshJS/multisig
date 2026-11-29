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

/** Props for any element that scrolls on its own and holds no focusable content. */
export const scrollableRegion = (className?: string) => ({
  tabIndex: 0,
  className: cn(className, SCROLLABLE_FOCUS),
});

/**
 * react-markdown overrides for prose that styles `pre` and `table` as their
 * own scroll containers (the blog, the vault, /bot-setup). `node` is the
 * hast node react-markdown passes along; it must not reach the DOM.
 */
export const scrollableMarkdownBlocks: Components = {
  pre: ({ node: _node, className, ...props }) => (
    <pre {...props} {...scrollableRegion(className)} />
  ),
  table: ({ node: _node, className, ...props }) => (
    <table {...props} {...scrollableRegion(className)} />
  ),
};
