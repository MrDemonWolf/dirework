"use client";

// Fumadocs' DocsPage with its table of contents inside landmarks. DocsPage renders <main>
// around the article; the TOC sits beside it, outside every landmark, and the mobile popover
// wraps its toggle in a bare <header>, which counts as a second banner. Wrapping both TOC
// slots in a <nav> (display: contents, so the grid placement is the TOC's own) names them as
// navigation landmarks and scopes that header. Both exist in the DOM at every width (CSS hides
// one), so they carry different names.
//
// A client component because slots are functions, which a server page can't hand to the
// (client) DocsPage.
//
// Also home to EditPageLink, the "Edit on GitHub" link under every page's body.

import type { ComponentProps } from "react";

import { BRAND } from "@dirework/overlay-kit";
import { DocsPage as FumadocsDocsPage, EditOnGitHub } from "fumadocs-ui/layouts/docs/page";
import { TOC, TOCPopover, TOCProvider } from "fumadocs-ui/layouts/docs/page/slots/toc";
import { SquarePen } from "lucide-react";

function TocNav(props: ComponentProps<typeof TOC>) {
  return (
    <nav aria-label="On this page" className="contents">
      <TOC {...props} />
    </nav>
  );
}

function TocPopoverNav(props: ComponentProps<typeof TOCPopover>) {
  return (
    <nav aria-label="Table of contents" className="contents">
      <TOCPopover {...props} />
    </nav>
  );
}

const slots = { toc: { provider: TOCProvider, main: TocNav, popover: TocPopoverNav } };

export function DocsPage(props: Omit<ComponentProps<typeof FumadocsDocsPage>, "slots">) {
  return <FumadocsDocsPage {...props} slots={slots} />;
}

/** Where the MDX sources live in the repository, relative to its root. */
const CONTENT_DIR = "apps/fumadocs/content/docs";

/**
 * Fumadocs' "Edit on GitHub" button for one page, opening the page's source file on `main`.
 * `path` is the page's file relative to content/docs (Fumadocs' `page.path`). The label is
 * Fumadocs' own plus a screen-reader note that it opens a new tab, as every external docs link
 * does. `self-start` keeps it button-sized in the article's flex column.
 */
export function EditPageLink({ path }: { path: string }) {
  return (
    <EditOnGitHub
      href={`${BRAND.links.repo}/blob/main/${CONTENT_DIR}/${path}`}
      className="self-start"
    >
      <SquarePen className="size-3.5" aria-hidden />
      Edit on GitHub
      <span className="sr-only"> (opens in a new tab)</span>
    </EditOnGitHub>
  );
}
