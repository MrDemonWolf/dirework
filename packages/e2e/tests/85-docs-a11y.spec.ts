import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import {
  type DocsServer,
  docsExportSkipReason,
  expectDocsExport,
  exportPagePaths,
  serveDocs,
  settleAnimations,
} from "./docs-export";

/**
 * axe over the docs site's static export (apps/fumadocs/out, written by verify.yml's
 * "Production build" step before this suite runs): every page its sitemap.xml lists, so a new
 * page is scanned without being added here, plus the 404 page, in the dark and the light
 * theme, at desktop and phone width; then the open states: the phone sidebar drawer, the
 * table-of-contents popover and the search dialog showing results. Unlike 80-a11y it fails on
 * ANY violation of WCAG 2.0/2.1/2.2 A and AA or axe's best practices (landmarks, headings,
 * region), since the docs have no data-dependent screens to excuse. AAA contrast is not gated:
 * the docs inherit the app palette, which targets AA.
 *
 * The export is served by a tiny static server (docs-export.ts, shared with the other docs
 * specs), so the spec needs no running docs dev server. Locally it skips when the export is
 * missing or older than its sources (`bun run build` in apps/fumadocs first); in CI a missing
 * export fails.
 */

const SKIP = docsExportSkipReason();
test.skip(SKIP !== null, SKIP ?? "");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

// Read when the file loads, to name one test per page. A skipped run has no export to read,
// so its one placeholder test skips too. An unreadable sitemap fails in beforeAll instead: a
// throw while the file loads would stop the whole suite, the app specs included.
let sitemapError: unknown;
function pagesToScan(): string[] {
  if (SKIP) return ["/"];
  try {
    return exportPagePaths();
  } catch (error) {
    sitemapError = error;
    return ["/"];
  }
}
const PAGES = pagesToScan();

/** No page has this path: the static server answers it with 404.html, as GitHub Pages does. */
const MISSING_PAGE = "/docs/this-page-does-not-exist";

const DESKTOP = { name: "desktop", width: 1280, height: 900 } as const;
const PHONE = { name: "phone", width: 390, height: 844 } as const;
const VIEWPORTS = [DESKTOP, PHONE] as const;
const SCHEMES = ["dark", "light"] as const;
type Scheme = (typeof SCHEMES)[number];

let docs: DocsServer | undefined;

test.beforeAll(async () => {
  expectDocsExport();
  if (sitemapError) throw sitemapError;
  docs = await serveDocs();
});

test.afterAll(async () => {
  await docs?.close();
});

test.use({ reducedMotion: "reduce" });

/** Loads `path` in the scheme at the viewport, once its h1 shows and the theme script ran. */
async function openPage(
  page: Page,
  path: string,
  scheme: Scheme,
  viewport: { width: number; height: number },
) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize(viewport);
  const response = await page.goto(`${docs?.origin}${path}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // The theme ("system" by default) is applied by a script; scan the settled palette.
  await page.waitForFunction(
    (dark) => document.documentElement.classList.contains("dark") === dark,
    scheme === "dark",
  );
  return response;
}

/** Runs axe once every fade has finished and fails on any violation, listing each node. */
async function expectNoViolations(page: Page, label: string): Promise<void> {
  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const failures = results.violations.map(
    (violation) =>
      `${violation.id} (${violation.impact}): ${violation.nodes
        .map((node) => node.target.join(" "))
        .join(", ")}`,
  );
  expect(failures, `axe violations on ${label}`).toEqual([]);
}

for (const scheme of SCHEMES) {
  for (const viewport of VIEWPORTS) {
    for (const path of PAGES) {
      test(`docs ${path} passes axe (${scheme}, ${viewport.name})`, async ({ page }) => {
        await openPage(page, path, scheme, viewport);
        await expectNoViolations(page, `${path} (${scheme}, ${viewport.name})`);
      });
    }

    test(`docs 404 page answers 404 and passes axe (${scheme}, ${viewport.name})`, async ({
      page,
    }) => {
      const response = await openPage(page, MISSING_PAGE, scheme, viewport);
      expect(response?.status(), "an unknown path is a real 404").toBe(404);
      await expect(page.locator("head > title"), "one document title").toHaveCount(1);
      await expect(
        page.getByRole("main").locator('a[href="/"]').first(),
        "a link home inside the page's main landmark",
      ).toBeVisible();
      await expectNoViolations(page, `the 404 page (${scheme}, ${viewport.name})`);
    });
  }

  test(`docs phone sidebar drawer, open, passes axe (${scheme})`, async ({ page }) => {
    await openPage(page, "/docs", scheme, PHONE);
    await page.getByRole("button", { name: "Open Sidebar" }).click();
    await expect(page.locator("#nd-sidebar-mobile")).toBeVisible();
    await expectNoViolations(page, `the open sidebar drawer (${scheme}, phone)`);
  });

  test(`docs table-of-contents popover, open, passes axe (${scheme})`, async ({ page }) => {
    // The popover replaces the side table of contents below 1280px wide.
    await openPage(page, "/docs/chat-commands", scheme, PHONE);
    await page.locator("[data-toc-popover-trigger]").click();
    await expect(page.locator("[data-toc-popover-content]")).toBeVisible();
    await expectNoViolations(page, `the open table of contents (${scheme}, phone)`);
  });

  test(`docs search dialog with results passes axe (${scheme})`, async ({ page }) => {
    await openPage(page, "/docs", scheme, DESKTOP);
    // Hydrated (the hotkey listener is attached) and the preloaded dialog chunks are in.
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("ControlOrMeta+k");
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox", { name: "Search" }).fill("overlay");
    await expect(dialog.getByRole("option").first()).toBeVisible();
    await expectNoViolations(page, `the search dialog with results (${scheme}, desktop)`);
  });
}
