// The docs site's 404: the export's 404.html, which GitHub Pages serves for every unknown path,
// and any notFound() (an unknown docs slug). It renders inside the root layout only, so it brings
// its own <main>, with the id the root layout's skip link targets (#nd-page, which DocsPage and
// the home page set on theirs). The root footer still gives the full site navigation.

import type { Metadata } from "next";
import Link from "next/link";

// One <title>, through the root layout's "%s | DireWork" template.
export const metadata: Metadata = {
  title: "Page not found",
};

export default function NotFound() {
  return (
    <main
      id="nd-page"
      className="flex flex-1 flex-col items-center justify-center px-4 py-24 text-center"
    >
      <h1 className="dw-display text-4xl font-bold tracking-tight text-fd-foreground">
        Page not found
      </h1>
      <p className="mt-4 max-w-md text-pretty text-fd-muted-foreground">
        The link may have a typo, or the page moved. This site doesn't load addresses that end in a
        slash, so drop a trailing <code className="dw-mono">/</code> and try again.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-3">
        <Link href="/docs" className="dw-btn dw-btn-primary min-h-11">
          Browse the docs
        </Link>
        <Link
          href="/"
          className="inline-flex min-h-11 items-center font-medium text-fd-primary underline-offset-4 hover:underline"
        >
          Back to home
        </Link>
      </div>
    </main>
  );
}
