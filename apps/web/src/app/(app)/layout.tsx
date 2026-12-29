// Shell for the signed-in app and public landing pages: skip link, header, the shared
// footer (docs/agents/frontend.md "Footer Convention") and the toast host. Overlays and the bot console
// live in other route groups and don't get this chrome.

import type { Metadata } from "next";

import { BRAND } from "@dirework/overlay-kit";

import { AppToaster } from "@/components/app-toaster";
import Header from "@/components/header";
import Providers from "@/components/providers";
import { ThemeColorSync } from "@/components/theme-color-sync";
import { linkVariants } from "@/components/ui/button";
import { VersionBadge } from "@/components/version-badge";
import { headingFontBodyCss } from "@/lib/heading-font";
import { landingLinks } from "@/lib/landing-links";
import { getServerSession } from "@/lib/server-session";
import { RENDER_GATE_LINK, shellReleased } from "@/lib/shell-hold";

// The install manifest (public/manifest.webmanifest) and the iOS home-screen tags live here, not in the
// root layout, so an OBS overlay or the bot console never fetches the manifest.
export const metadata: Metadata = {
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "DireWork" },
};

/**
 * Optional legal links render only when their URLs are configured on the web worker.
 * The header gets the server session as a prop, so the nav and account menu are in the
 * first paint; `getServerSession` is `cache()`d, so the page's `requireSession()` reuses
 * this same fetch.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // A throw here would bypass (app)/error.tsx (it sits below this layout), so an
  // unreachable api renders a signed-out header; the page's own check still throws into
  // the error boundary with its retry.
  const session = await getServerSession().catch(() => null);
  // A page that registered its prefetch (lib/shell-hold.ts) is written into this shell
  // finished, instead of streaming its loading.tsx skeleton first. A no-op for the others.
  const pageFinished = await shellReleased();
  // Plain worker vars surfaced through process.env by OpenNext — the web
  // worker has no @dirework/env/server (that module is cloudflare:workers +
  // D1 bindings owned by the api worker).
  const privacyPolicyUrl = process.env.PRIVACY_POLICY_URL;
  const termsOfServiceUrl = process.env.TERMS_OF_SERVICE_URL;
  const showLegalLinks = privacyPolicyUrl || termsOfServiceUrl;
  const commitSha = process.env.NEXT_PUBLIC_COMMIT_SHA;
  // The account menu's two outbound links: this deploy's docs and the repo's issue form.
  const { docs, reportProblem } = landingLinks(process.env.DOCS_URL);

  // The theme and React Query providers live here, not in the root layout, so the OBS
  // overlays and the bot page never load next-themes (components/providers.tsx).
  return (
    <Providers>
      {/* A finished held page: the first paint waits for the whole document, so no browser
          paints the loading.tsx skeleton React still writes ahead of it (lib/shell-hold.ts). */}
      {pageFinished && <link {...RENDER_GATE_LINK} />}
      {/* The heading face (preloaded) is published from this layout, not the root, so OBS
          overlays never fetch it; `--font-heading` in index.css falls back to the body face
          wherever the variable is absent. It goes on <body> rather than this wrapper because
          dialogs and menus portal to <body> and would otherwise lose it. */}
      <style href="heading-font" precedence="default">
        {headingFontBodyCss}
      </style>
      <div className="grid min-h-svh grid-rows-[auto_1fr_auto]">
        <a
          href="#main"
          className="sr-only z-(--z-skip-link) rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          Skip to content
        </a>
        <ThemeColorSync />
        <Header session={session} accountLinks={{ docs, reportProblem }} />
        {/* Safe-area side insets (landscape phones with viewport-fit=cover) add to each
            page's own gutter; the header, footer and save bar pad themselves the same way.
            min-w-0: a grid item's default min-width is its min-content width, so one wide
            child (the Theme Center preset rail) widened the whole page past a phone. */}
        <main
          id="main"
          className="min-w-0 pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]"
        >
          {children}
        </main>
        {/* suppressHydrationWarning: the copyright year comes from `new Date()`, which can differ
          between the server render and the client around New Year. */}
        <footer
          className="border-t border-border/40 py-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] text-center text-xs text-muted-foreground"
          suppressHydrationWarning
        >
          <div className="flex flex-wrap items-center justify-center gap-x-3">
            <span>
              &copy; {new Date().getFullYear()}{" "}
              <a
                href={BRAND.links.repo}
                target="_blank"
                rel="noopener noreferrer"
                className={linkVariants({ variant: "quiet" })}
              >
                DireWork
              </a>{" "}
              by{" "}
              <a
                href={BRAND.owner.url}
                target="_blank"
                rel="noopener noreferrer"
                className={linkVariants({ variant: "quiet" })}
              >
                {BRAND.owner.name}
              </a>
            </span>
            {/* Renders its own leading separator, so nothing dangles when there is no SHA.
                Only the signed-in owner's tab checks for a newer deploy (one Worker request
                per check, VERSION_CHECK_MS); viewers on / and /setup get the static SHA. */}
            <VersionBadge sha={commitSha} checkForUpdates={session?.user?.isOwner === true} />
          </div>
          {showLegalLinks && (
            <div className="mt-2 flex items-center justify-center gap-3">
              {privacyPolicyUrl && (
                <a
                  href={privacyPolicyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkVariants({ variant: "quiet" })}
                >
                  Privacy Policy
                </a>
              )}
              {privacyPolicyUrl && termsOfServiceUrl && <span>&middot;</span>}
              {termsOfServiceUrl && (
                <a
                  href={termsOfServiceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkVariants({ variant: "quiet" })}
                >
                  Terms of Service
                </a>
              )}
            </div>
          )}
        </footer>
      </div>
      {/* The one toast host: here, not in Providers, so the OBS overlays and the bot
          page never load it; after the grid, so its live region doesn't become a grid row. */}
      <AppToaster />
    </Providers>
  );
}
