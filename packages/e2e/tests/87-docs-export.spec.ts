import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { BRAND } from "@dirework/overlay-kit";
import { expect, type Page, test } from "@playwright/test";

import {
  DOCS_APP,
  DOCS_OUT,
  type DocsServer,
  docsExportSkipReason,
  docsSitePath,
  expectDocsExport,
  exportPagePaths,
  listFiles,
  REPO_ROOT,
  resolveFile,
  serveDocs,
} from "./docs-export";
import { elements, idsOf, markup, startTags, type Tag, textOf, withoutSvg } from "./docs-html";

/**
 * The docs export's contract, read from its files (apps/fumadocs/out, served or scanned as
 * GitHub Pages would): the page lists agree (content files, meta.json, sitemap.xml and the
 * sidebar), every same-site link and #fragment resolves, every id is unique on its page and
 * free of whitespace, new-tab links carry noopener, GitHub links name this repository and
 * files it has, every image has alt text, each page has one title, its canonical URL and an
 * Open Graph image that exists, robots.txt and llms-full.txt cover the site, the legal pages
 * carry a real "Last updated" date, and every Deploy to Cloudflare button points at this
 * repository with a self-hosted badge. It lives here, not in a Vitest suite, because
 * verify.yml runs the unit tests before it builds the export.
 *
 * Only the sidebar needs a browser (fumadocs renders a closed folder's pages only once it
 * opens); everything else is fs plus the small HTML scanner in docs-html.ts. Locally it skips
 * when the export is missing or older than its sources; in CI a missing export fails.
 */

const SKIP = docsExportSkipReason();
test.skip(SKIP !== null, SKIP ?? "");

/** The MDX sources the export was built from. */
const CONTENT = join(DOCS_APP, "content/docs");
const DOCS_ORIGIN = new URL(BRAND.links.docs).origin;
/** Cloudflare's deploy page for this repository (cloudflare.com's own button snippet). */
const DEPLOY_BUTTON_HREF = `https://deploy.workers.cloudflare.com/?url=${BRAND.links.repo}`;
/** Where the Deploy to Cloudflare button must show: the home page and its own docs page. */
const DEPLOY_BUTTON_PAGES = ["/", "/docs/deployment/one-click"];
/**
 * Every page's Open Graph card: SHARE_CARD_SIZE in @dirework/overlay-kit/share-card (a .tsx
 * module that needs React, so it isn't imported here).
 */
const OG_IMAGE_SIZE = "1200x630";
/** The footer links both from every page. */
const LEGAL_PAGES = ["/docs/privacy-policy", "/docs/terms-of-service"];

let docs: DocsServer | undefined;

test.beforeAll(async () => {
  expectDocsExport();
  docs = await serveDocs();
});

test.afterAll(async () => {
  await docs?.close();
});

/** Problems grouped by what is wrong, each with the files it was found in. */
class Problems {
  private readonly found = new Map<string, Set<string>>();

  add(problem: string, where: string): void {
    const files = this.found.get(problem) ?? new Set<string>();
    files.add(where);
    this.found.set(problem, files);
  }

  list(): string[] {
    return [...this.found].map(([problem, files]) => `${problem} [${[...files].join(", ")}]`);
  }
}

interface ExportPage {
  /** The file, relative to the export ("docs/overlays.html"). */
  name: string;
  /** The URL path the file is served at ("/docs/overlays"). */
  path: string;
  /** Its markup with script and style bodies blanked (docs-html.ts `markup`). */
  html: string;
}

const markupCache = new Map<string, string>();
function readMarkup(file: string): string {
  let html = markupCache.get(file);
  if (html === undefined) {
    html = markup(readFileSync(file, "utf8"));
    markupCache.set(file, html);
  }
  return html;
}

/** Every HTML file in the export, with the path GitHub Pages serves it at. */
function exportHtmlPages(): ExportPage[] {
  return listFiles(DOCS_OUT)
    .filter((file) => file.endsWith(".html"))
    .map((file) => {
      const name = relative(DOCS_OUT, file).split(sep).join("/");
      const path = `/${name.replace(/\.html$/, "").replace(/(^|\/)index$/, "")}`;
      return { name, path, html: readMarkup(file) };
    });
}

/** The export's HTML file for a page path ("/" is index.html). */
function pageFile(path: string): string | null {
  return resolveFile(path === "/" ? "/index.html" : path);
}

/** Every URL a tag makes the browser load or follow: href on a/area/link, src and srcset. */
function linkedUrls(tag: Tag): string[] {
  const urls: string[] = [];
  const href = tag.attrs.get("href");
  if (href !== undefined && ["a", "area", "link"].includes(tag.name)) urls.push(href);
  const src = tag.attrs.get("src");
  if (src) urls.push(src);
  for (const candidate of (tag.attrs.get("srcset") ?? "").split(",")) {
    const url = candidate.trim().split(/\s+/)[0];
    if (url) urls.push(url);
  }
  return urls;
}

/** The fragment a URL names, decoded ("" for none), or null when it can't be decoded. */
function fragmentOf(url: URL): string | null {
  try {
    return decodeURIComponent(url.hash.slice(1));
  } catch {
    return null;
  }
}

function attrTokens(tag: Tag, name: string): string[] {
  return (tag.attrs.get(name) ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

function metaContents(html: string, property: string): string[] {
  return startTags(html, "meta")
    .filter((tag) => tag.attrs.get("property") === property)
    .map((tag) => tag.attrs.get("content") ?? "");
}

/** A PNG's pixel size from its IHDR chunk, or null when the file isn't a PNG. */
function pngSize(file: string): { width: number; height: number } | null {
  const bytes = readFileSync(file);
  const png = bytes.length >= 24 && bytes.toString("latin1", 1, 4) === "PNG";
  if (!png || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// ---- page lists ----------------------------------------------------------------------------

// fumadocs-core's page-tree builder (source/page-tree/builder.ts) reads these entries.
const SEPARATOR_ENTRY = /^---(?:\[[^\]]+\])?.+---$|^---$/;
const LINK_ENTRY = /^(?:external:)?(?:\[[^\]]+\])?\[[^\]]+\]\([^)]+\)$/;
const GROUP_FOLDER = /^\(.+\)$/;

/** The URL of the page at `segments` under content/docs; a "(group)" folder adds no slug. */
function docsUrl(segments: string[]): string {
  const slugs = segments.filter((segment) => !GROUP_FOLDER.test(segment));
  return slugs.length > 0 ? `/docs/${slugs.join("/")}` : "/docs";
}

function isPage(dir: string, name: string): boolean {
  return existsSync(join(dir, `${name}.mdx`)) || existsSync(join(dir, `${name}.md`));
}

function isFolder(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

/** Every .mdx / .md file under content/docs, as its URL, sorted. */
function contentPageUrls(): string[] {
  return listFiles(CONTENT)
    .filter((file) => /\.mdx?$/.test(file))
    .map((file) => {
      const segments = relative(CONTENT, file)
        .replace(/\.mdx?$/, "")
        .split(sep);
      if (segments.at(-1) === "index") segments.pop();
      return docsUrl(segments);
    })
    .sort();
}

function metaPages(dir: string): string[] {
  const file = join(dir, "meta.json");
  if (!existsSync(file)) return ["..."];
  return (JSON.parse(readFileSync(file, "utf8")) as { pages?: string[] }).pages ?? ["..."];
}

/** The pages and folders of `dir` that its meta.json doesn't name: fumadocs' "..." order. */
function restOf(dir: string, segments: string[], listed: Set<string>): string[] {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || /\.mdx?$/.test(entry.name))
    .map((entry) => entry.name.replace(/\.mdx?$/, ""))
    .filter((name) => !listed.has(name));
  const rank = (name: string) => (name === "index" ? 0 : isFolder(join(dir, name)) ? 2 : 1);
  return [...new Set(names)]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .flatMap((name) => pageOrder(dir, segments, name));
}

function pageOrder(dir: string, segments: string[], name: string): string[] {
  const path = join(dir, name);
  if (isFolder(path)) return metaPageOrder(path, [...segments, name]);
  if (isPage(dir, name)) return [docsUrl(name === "index" ? segments : [...segments, name])];
  throw new Error(`${relative(REPO_ROOT, join(dir, "meta.json"))} lists "${name}": no such page`);
}

/**
 * The docs pages in sidebar order, read the way fumadocs builds its page tree: each folder's
 * meta.json `pages` top to bottom; a separator ("---Deploy---") or link entry isn't a page; a
 * folder's index page is the folder's own link, ahead of its children, unless its meta.json
 * lists "index" (then it is a child where it is listed); "..." is every page not listed, index
 * first, then pages, then folders, by name. Anything else ("!page", "...folder") throws:
 * teach this walk the entry first.
 */
function metaPageOrder(dir = CONTENT, segments: string[] = []): string[] {
  const entries = metaPages(dir);
  const listed = new Set(entries);
  const order: string[] = [];
  if (segments.length > 0 && !listed.has("index") && isPage(dir, "index")) {
    order.push(docsUrl(segments));
    listed.add("index");
  }
  for (const entry of entries) {
    if (SEPARATOR_ENTRY.test(entry) || LINK_ENTRY.test(entry)) continue;
    if (entry === "...") order.push(...restOf(dir, segments, listed));
    else if (/^(!|\.\.\.|z\.\.\.a$)/.test(entry)) {
      throw new Error(`${relative(REPO_ROOT, join(dir, "meta.json"))}: "${entry}" isn't handled`);
    } else order.push(...pageOrder(dir, segments, entry));
  }
  return order;
}

/** The desktop sidebar's /docs links, top to bottom, with every folder opened. */
async function sidebarLinks(page: Page): Promise<string[]> {
  await page.goto(`${docs?.origin}/docs`);
  // Hydrated: a folder only opens once React handles the click.
  await page.waitForLoadState("networkidle");
  const sidebar = page.locator("#nd-sidebar");
  await expect(sidebar).toBeVisible();
  // A folder without an index page is a button; one with an index page is a link whose
  // chevron (data-icon) toggles it. A nested folder shows up once its parent opens.
  const closed = sidebar.locator(
    ':is([data-state="closed"] > button[data-state="closed"], [data-state="closed"] > a > svg[data-icon])',
  );
  for (let opened = 0; opened < 50 && (await closed.count()) > 0; opened += 1) {
    await closed.first().click();
  }
  await expect(closed, "every sidebar folder opened").toHaveCount(0);
  return sidebar
    .locator('a[href^="/docs"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
}

test("content files, meta.json, sitemap.xml and the sidebar list the same docs pages", async ({
  page,
}) => {
  const files = contentPageUrls();
  const order = metaPageOrder();
  const repeated = order.filter((url, index) => order.indexOf(url) !== index);
  expect(repeated, "meta.json lists each page once").toEqual([]);
  expect([...order].sort(), "meta.json lists every content/docs page (none orphaned)").toEqual(
    files,
  );

  const sitemap = exportPagePaths();
  expect(
    sitemap.filter((path) => path === "/"),
    "sitemap.xml lists the home page once",
  ).toHaveLength(1);
  expect(
    sitemap.filter((path) => path !== "/").sort(),
    "sitemap.xml lists every content/docs page once",
  ).toEqual(files);

  expect(await sidebarLinks(page), "the sidebar shows meta.json's pages in its order").toEqual(
    order,
  );
});

// ---- links ---------------------------------------------------------------------------------

test("every same-site link and #fragment in the export resolves", () => {
  const problems = new Problems();
  for (const page of exportHtmlPages()) {
    const base = new URL(page.path, BRAND.links.docs);
    for (const tag of startTags(page.html)) {
      for (const raw of linkedUrls(tag)) {
        let url: URL;
        try {
          url = new URL(raw, base);
        } catch {
          problems.add(`${raw}: not a URL`, page.name);
          continue;
        }
        // External, mailto: and the localhost URLs getting-started shows are someone else's.
        if (url.origin !== DOCS_ORIGIN) continue;
        const file = pageFile(url.pathname);
        if (!file) {
          problems.add(`${raw}: no file in the export`, page.name);
          continue;
        }
        const fragment = fragmentOf(url);
        if (fragment === null) problems.add(`${raw}: malformed #fragment`, page.name);
        else if (fragment && !(file.endsWith(".html") && idsOf(readMarkup(file)).has(fragment))) {
          problems.add(`${raw}: no id="${fragment}" in ${relative(DOCS_OUT, file)}`, page.name);
        }
      }
    }
  }
  expect(problems.list(), "broken same-site links").toEqual([]);
});

/**
 * Anchors older README copies deep-link (forks keep their README). Nothing inside the export
 * links them, so the test above can't notice a heading that moved; these stubs stay on
 * /docs/deployment for that reason (docs-ia-style link contracts, AGENTS.md).
 */
const README_ANCHORS = ["#quick-start", "#free-plan-limits", "#updating-your-instance"];

/** A source file's text, from the repo root. */
function repoText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

test("the docs URLs linked from outside the docs keep resolving", () => {
  // The web app's claim page links the recovery steps; the bot's !dwhelp reply the command list.
  const recovery = repoText("apps/web/src/app/(app)/setup/setup-content.tsx").match(
    /RECOVERY_ANCHOR = "(#[^"]+)"/,
  )?.[1];
  const helpPath = repoText("packages/api/src/bot/commands.ts").match(
    /\$\{ctx\.docsUrl\}(\/docs\/[\w-]+)/,
  )?.[1];
  expect(recovery, "setup-content.tsx RECOVERY_ANCHOR").toBeTruthy();
  expect(helpPath, "the !dwhelp reply's docs path").toBeTruthy();
  // Every docs URL the current README links, anchors included.
  const docsOrigin = BRAND.links.docs.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const docsUrl = new RegExp(`${docsOrigin}(/[^\\s)"'<>]*)`, "g");
  const fromReadme = [...repoText("README.md").matchAll(docsUrl)].map(([, path = ""]) => path);
  expect(fromReadme.length, "README links the docs").toBeGreaterThan(0);

  const problems = new Problems();
  const targets = [
    `/docs/deployment${recovery}`,
    `${helpPath}`,
    ...README_ANCHORS.map((anchor) => `/docs/deployment${anchor}`),
    ...fromReadme,
  ];
  for (const target of targets) {
    const url = new URL(target, BRAND.links.docs);
    const file = pageFile(url.pathname);
    if (!file) {
      problems.add(`${target}: no file in the export`, "outside link");
      continue;
    }
    const fragment = fragmentOf(url);
    if (fragment === null) problems.add(`${target}: malformed #fragment`, "outside link");
    else if (fragment && !idsOf(readMarkup(file)).has(fragment)) {
      problems.add(`${target}: no id="${fragment}" in ${relative(DOCS_OUT, file)}`, "outside link");
    }
  }
  expect(problems.list(), "docs URLs linked from outside the docs").toEqual([]);
});

test("every id in the export is unique on its page and has no whitespace", () => {
  // HTML forbids whitespace in an id: a #fragment can't name it, and aria-controls splits on
  // it, so a selected tab whose id has a space controls nothing (axe: aria-valid-attr-value).
  // fumadocs' <Tabs> dashes only the first space of an item ("Deploy button (beta)" becomes
  // "deploy-button (beta)"), so a tab label holds one space at most. Checked here because axe
  // sees only the selected tab.
  const problems = new Problems();
  for (const page of exportHtmlPages()) {
    const seen = new Set<string>();
    for (const tag of startTags(page.html)) {
      const id = tag.attrs.get("id");
      if (id === undefined) continue;
      if (id === "" || /\s/.test(id)) {
        problems.add(`id="${id}" is empty or has whitespace`, page.name);
      } else if (seen.has(id)) {
        problems.add(`id="${id}" is repeated`, page.name);
      }
      seen.add(id);
    }
  }
  expect(problems.list(), "invalid ids").toEqual([]);
});

test("new-tab links carry noopener, and GitHub links name this repository and its files", () => {
  const problems = new Problems();
  const repo = BRAND.links.repo.toLowerCase();
  // Any owner: a fork's URL or a typo is still a link to "a" dirework repository.
  const githubDirework = /^https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/dirework(?:[/?#]|$)/i;
  for (const page of exportHtmlPages()) {
    for (const link of startTags(withoutSvg(page.html), "a")) {
      const href = link.attrs.get("href") ?? "";
      if (link.attrs.get("target") === "_blank" && !attrTokens(link, "rel").includes("noopener")) {
        problems.add(`${href}: target=_blank without rel="noopener"`, page.name);
      }
      if (githubDirework.test(href) && !href.toLowerCase().startsWith(repo)) {
        problems.add(`${href}: not ${BRAND.links.repo}`, page.name);
      }
      // A file link (the "Edit on GitHub" link, a source reference) must name a path the
      // checkout has: main is what this branch becomes.
      const file = href.toLowerCase().startsWith(`${repo}/`)
        ? /^\/(?:blob|tree|edit|raw)\/main\/([^?#]*)/.exec(href.slice(repo.length))?.[1]
        : undefined;
      if (file !== undefined) {
        let path: string;
        try {
          path = decodeURIComponent(file);
        } catch {
          problems.add(`${href}: malformed path`, page.name);
          continue;
        }
        if (!existsSync(join(REPO_ROOT, path))) {
          problems.add(`${href}: no ${path || "."} in the repository`, page.name);
        }
      }
    }
  }
  expect(problems.list(), "external link problems").toEqual([]);
});

test("every image in the export has alt text", () => {
  const problems = new Problems();
  for (const page of exportHtmlPages()) {
    for (const image of startTags(page.html, "img")) {
      if (!image.attrs.get("alt")?.trim()) {
        problems.add(`<img src="${image.attrs.get("src") ?? ""}"> has no alt text`, page.name);
      }
    }
  }
  expect(problems.list(), "images without alt text").toEqual([]);
});

// ---- metadata and site files ---------------------------------------------------------------

test("each page has one title, its canonical URL and one 1200x630 Open Graph image", () => {
  const problems = new Problems();
  for (const path of exportPagePaths()) {
    const file = pageFile(path);
    if (!file) {
      problems.add("in sitemap.xml but not in the export", path);
      continue;
    }
    // An inline SVG's <title> names the drawing, not the document.
    const html = withoutSvg(readMarkup(file));
    const titles = elements(html, "title").length;
    if (titles !== 1) problems.add(`${titles} <title> elements`, path);

    const canonical = startTags(html, "link")
      .filter((link) => attrTokens(link, "rel").includes("canonical"))
      .map((link) => link.attrs.get("href"));
    const expected = path === "/" ? BRAND.links.docs : `${BRAND.links.docs}${path}`;
    if (canonical.length !== 1 || canonical[0] !== expected) {
      problems.add(`canonical ${JSON.stringify(canonical)}, expected ${expected}`, path);
    }

    // One share card per page, declared at its real size and served by the export.
    const images = metaContents(html, "og:image");
    if (images.length !== 1) problems.add(`${images.length} og:image tags, not 1`, path);
    const declared = `${metaContents(html, "og:image:width")[0]}x${metaContents(html, "og:image:height")[0]}`;
    if (declared !== OG_IMAGE_SIZE) {
      problems.add(`og:image declared as ${declared}, not ${OG_IMAGE_SIZE}`, path);
    }
    for (const image of images) {
      const url = new URL(image, BRAND.links.docs);
      const imageFile = url.origin === DOCS_ORIGIN ? resolveFile(url.pathname) : null;
      if (!imageFile) {
        problems.add(`og:image ${image} is not a file in the export`, path);
        continue;
      }
      const size = pngSize(imageFile);
      const actual = size ? `a ${size.width}x${size.height} PNG` : "not a PNG";
      if (actual !== `a ${OG_IMAGE_SIZE} PNG`) {
        problems.add(`og:image ${image} is ${actual}, not a ${OG_IMAGE_SIZE} PNG`, path);
      }
    }
  }
  expect(problems.list(), "page metadata problems").toEqual([]);
});

test("robots.txt names the sitemap, and llms-full.txt has every docs page", () => {
  const robots = readFileSync(join(DOCS_OUT, "robots.txt"), "utf8");
  const sitemaps = [...robots.matchAll(/^sitemap:\s*(\S+)\s*$/gim)].map(([, url]) => url);
  expect(sitemaps, "robots.txt's Sitemap line").toEqual([`${BRAND.links.docs}/sitemap.xml`]);
  expect(docsSitePath(sitemaps[0] ?? ""), "the sitemap is on the docs site").toBe("/sitemap.xml");

  const headings = readFileSync(join(DOCS_OUT, "llms-full.txt"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("# "));
  const missing: string[] = [];
  for (const path of exportPagePaths().filter((page) => page.startsWith("/docs"))) {
    const file = pageFile(path);
    // og:title is the page's own title (page.data.title), without the "| DireWork" suffix.
    const title = file ? metaContents(readMarkup(file), "og:title")[0] : undefined;
    if (!title) {
      missing.push(`${path} (no og:title)`);
      continue;
    }
    const heading = `# ${title}`;
    if (!headings.some((line) => line === heading || line.startsWith(`${heading} (`))) {
      missing.push(`${path} ("${heading}")`);
    }
  }
  expect(missing, "docs pages without a heading in llms-full.txt").toEqual([]);
});

test("the legal pages show a Last updated date no later than today, and every page links them", () => {
  for (const path of LEGAL_PAGES) {
    const file = pageFile(path);
    expect(file, `${path} is in the export`).not.toBeNull();
    const html = readMarkup(file ?? "");
    const text = textOf(elements(html, "main")[0]?.inner ?? html);
    const stamp = /Last updated:\s*([A-Z][a-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
    expect(stamp, `${path} shows "Last updated: <date>"`).toBeTruthy();
    const date = new Date(stamp ?? "");
    expect(Number.isNaN(date.getTime()), `${path}'s date "${stamp}" parses`).toBe(false);
    expect(date.getTime(), `${path}'s date "${stamp}" is not in the future`).toBeLessThanOrEqual(
      Date.now(),
    );
  }

  const problems = new Problems();
  for (const page of exportHtmlPages()) {
    const hrefs = new Set(startTags(page.html, "a").map((link) => link.attrs.get("href")));
    for (const path of LEGAL_PAGES) {
      if (!hrefs.has(path)) problems.add(`no link to ${path}`, page.name);
    }
  }
  expect(problems.list(), "pages whose footer misses a legal page").toEqual([]);
});

// ---- Deploy to Cloudflare ------------------------------------------------------------------

test("every Deploy to Cloudflare button opens this repository's deploy page with a self-hosted badge", () => {
  const problems = new Problems();
  const shownOn = new Set<string>();
  for (const page of exportHtmlPages()) {
    const buttons = elements(page.html, "a").filter((link) => link.attrs.has("data-deploy-button"));
    for (const button of buttons) {
      shownOn.add(page.path);
      const href = button.attrs.get("href");
      if (href !== DEPLOY_BUTTON_HREF) {
        problems.add(`href ${href}, not ${DEPLOY_BUTTON_HREF}`, page.name);
      }
      const images = startTags(button.inner, "img");
      if (images.length !== 1) problems.add(`${images.length} <img> badges, not 1`, page.name);
      for (const image of images) {
        const alt = image.attrs.get("alt");
        if (alt !== "Deploy to Cloudflare") problems.add(`badge alt "${alt}"`, page.name);
        const src = image.attrs.get("src") ?? "";
        const url = new URL(src, new URL(page.path, BRAND.links.docs));
        // Self-hosted: the docs never load Cloudflare's badge, so a page view requests nothing
        // from a third party.
        if (url.origin !== DOCS_ORIGIN || !resolveFile(url.pathname)) {
          problems.add(`badge src ${src} is not a file in the export`, page.name);
        }
      }
    }
  }
  expect(problems.list(), "Deploy to Cloudflare button problems").toEqual([]);
  expect(
    DEPLOY_BUTTON_PAGES.filter((path) => !shownOn.has(path)),
    "pages that must show the Deploy to Cloudflare button",
  ).toEqual([]);
});
