import Link from "next/link";

/**
 * Not-found page.
 *
 * Without this file Next renders 404s through _error, whose getInitialProps
 * opts the route out of static generation: every unknown URL — most of them
 * scanners probing for /wp-login.php and the like — cost a server render and
 * went out with `Cache-Control: no-store`. A page with no data fetching is
 * generated once at build time and served as a static file.
 *
 * The <head> (title, noindex) comes from routeSeo["/404"] via _app, like every
 * other route. /404 is a light route, so the page must not import anything
 * from the Cardano stack; the bundle budget holds it to that.
 */

// Where a lost visitor most likely meant to go. All light routes, so
// prefetching them does not pull in the wallet runtime.
const SUGGESTIONS = [
  { href: "/getting-started", label: "Getting started" },
  { href: "/governance", label: "Governance" },
  { href: "/verify", label: "Verify a sign-off proof" },
  { href: "/blog", label: "Blog" },
] as const;

export default function NotFoundPage() {
  return (
    <div className="flex h-full min-h-[400px] flex-col items-center justify-center px-4">
      <div className="w-full max-w-md rounded-lg border border-zinc-200 bg-white/80 shadow-lg backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-950/80">
        <div className="flex flex-col items-center space-y-6 p-8 text-center">
          <div className="space-y-2">
            <p
              className="text-4xl font-bold text-zinc-900 dark:text-zinc-50"
              aria-hidden="true"
            >
              404
            </p>
            <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-50">
              Page not found
            </h1>
            <p className="max-w-sm text-sm text-zinc-600 dark:text-zinc-400">
              The page you&apos;re looking for doesn&apos;t exist or has been
              moved.
            </p>
          </div>

          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-md bg-zinc-900 px-6 py-3 text-sm font-medium text-zinc-50 transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 dark:bg-zinc-50 dark:text-zinc-900"
          >
            Go home
          </Link>

          <nav aria-label="Suggested pages" className="w-full">
            <ul className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm">
              {SUGGESTIONS.map(({ href, label }) => (
                <li key={href}>
                  <Link
                    href={href}
                    className="text-zinc-700 underline underline-offset-4 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-zinc-300 dark:hover:text-zinc-50"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </div>
    </div>
  );
}
