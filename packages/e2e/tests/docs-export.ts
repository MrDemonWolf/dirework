import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BRAND } from "@dirework/overlay-kit";
import { expect, type Page } from "@playwright/test";

import { decodeEntities } from "./docs-html";

/**
 * The docs site's static export, written by verify.yml's "Production build" step before the
 * suite runs (locally: `bun run build` in apps/fumadocs). `DIREWORK_DOCS_OUT` points the docs
 * specs at another export, such as one built in a scratch copy of the repo; the sources the
 * freshness check and 87-docs-export read are then that copy's (DOCS_APP, REPO_ROOT).
 */
export const DOCS_OUT = process.env.DIREWORK_DOCS_OUT
  ? resolve(process.env.DIREWORK_DOCS_OUT)
  : fileURLToPath(new URL("../../../apps/fumadocs/out", import.meta.url));

/** The docs app that wrote the export (apps/fumadocs): its content/, src/ and configs. */
export const DOCS_APP = dirname(DOCS_OUT);

/** The checkout DOCS_APP lives in. */
export const REPO_ROOT = resolve(DOCS_APP, "../..");

/**
 * What the export is built from: a change under any of these needs a rebuild. Dependency
 * versions (bun.lock) are left out, so a bump alone doesn't skip the local docs specs.
 */
const EXPORT_SOURCES = [
  join(DOCS_APP, "src"),
  join(DOCS_APP, "content"),
  join(DOCS_APP, "source.config.ts"),
  join(DOCS_APP, "next.config.mjs"),
  join(DOCS_APP, "postcss.config.mjs"),
  join(DOCS_APP, "package.json"),
  join(REPO_ROOT, "packages/overlay-kit/src"),
  join(REPO_ROOT, "packages/fonts/files"),
];

/** Every file under `dir`, recursively, as sorted absolute paths ([] when it is missing). */
export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files.sort();
}

/** The most recently modified source file, or null when none exists. */
function newestSource(): { file: string; mtimeMs: number } | null {
  let newest: { file: string; mtimeMs: number } | null = null;
  for (const source of EXPORT_SOURCES) {
    if (!existsSync(source)) continue;
    const files = statSync(source).isFile() ? [source] : listFiles(source);
    for (const file of files) {
      const { mtimeMs } = statSync(file);
      if (!newest || mtimeMs > newest.mtimeMs) newest = { file, mtimeMs };
    }
  }
  return newest;
}

/**
 * Why the docs specs can't run against the export here, or null when they can. Locally a
 * missing export, or one older than any file it is built from, skips them with the fix: a
 * stale export passes or fails for a site nobody ships. In CI it is always null, since
 * verify.yml builds the export from the same checkout first; `expectDocsExport` then fails a
 * missing one.
 */
export function docsExportSkipReason(): string | null {
  if (process.env.CI) return null;
  const index = join(DOCS_OUT, "index.html");
  if (!existsSync(index)) {
    return `docs export missing at ${DOCS_OUT}: run \`bun run build\` in apps/fumadocs`;
  }
  const newest = newestSource();
  if (newest && newest.mtimeMs > statSync(index).mtimeMs) {
    return `docs export is older than ${relative(REPO_ROOT, newest.file)}: rebuild docs (\`bun run build\` in apps/fumadocs)`;
  }
  return null;
}

/** Fails when the export isn't there (CI builds it before the suite, so this is a broken build). */
export function expectDocsExport(): void {
  expect(existsSync(join(DOCS_OUT, "index.html")), `docs export at ${DOCS_OUT}`).toBe(true);
}

/** A URL on the docs site (BRAND.links.docs) as a site path, "/" for the origin; null when it is elsewhere. */
export function docsSitePath(url: string): string | null {
  const origin = BRAND.links.docs;
  if (url === origin || url === `${origin}/`) return "/";
  return url.startsWith(`${origin}/`) ? url.slice(origin.length) : null;
}

/**
 * The export's pages as site paths ("/", "/docs", "/docs/overlays"), in sitemap.xml order:
 * the home page plus every docs page (apps/fumadocs/src/app/sitemap.ts), so a new page is
 * scanned without being listed here. Throws on a missing sitemap or a URL off the docs site.
 */
export function exportPagePaths(): string[] {
  const sitemap = join(DOCS_OUT, "sitemap.xml");
  if (!existsSync(sitemap)) throw new Error(`no sitemap.xml in the docs export at ${DOCS_OUT}`);
  return [...readFileSync(sitemap, "utf8").matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(
    ([, loc = ""]) => {
      const path = docsSitePath(decodeEntities(loc));
      if (path === null) throw new Error(`sitemap.xml lists ${loc}, outside ${BRAND.links.docs}`);
      return path;
    },
  );
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};

/**
 * The export's file for a URL path: exact file, `<path>.html`, or `<path>/index.html`, the
 * way GitHub Pages resolves it (a trailing slash finds only `index.html`). Null when none
 * exists, or the path is malformed.
 */
export function resolveFile(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const clean = normalize(decoded).replace(/^(\.\.[/\\])+/, "");
  for (const candidate of [clean, `${clean}.html`, join(clean, "index.html")]) {
    const file = join(DOCS_OUT, candidate);
    if (file.startsWith(DOCS_OUT) && existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

/**
 * Waits until no finite CSS animation or transition is running. axe reads computed colors, so
 * a label caught mid-fade measures as low contrast: fumadocs' table-of-contents trigger
 * cross-fades the page name and the active heading after load (a transition, which
 * `reducedMotion: "reduce"` doesn't stop), and a fast machine scanned it mid-fade. Two frames
 * first, so a fade the last render queued has started; infinite ones never finish, so they
 * are left alone.
 */
export async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await frame();
    for (let round = 0; round < 10; round += 1) {
      const running = document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
        );
      if (running.length === 0) return;
      await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    }
  });
}

export interface DocsServer {
  origin: string;
  /** How many requests for a URL path reached the server (browser cache hits never do). */
  hits(path: string): number;
  close(): Promise<void>;
}

/**
 * Serve the export with GitHub Pages' caching header: every file `cache-control: max-age=600`
 * (live, 2026-11-04), so the browser caches what it caches in production. 86-docs-search
 * relies on it: without it the search index downloads twice. An unknown path gets 404.html
 * with a 404 status, as on Pages.
 */
export async function serveDocs(): Promise<DocsServer> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    seen.push(path);
    const file = resolveFile(path === "/" ? "/index.html" : path);
    res.writeHead(file ? 200 : 404, {
      "content-type": file ? (TYPES[extname(file)] ?? "application/octet-stream") : TYPES[".html"],
      "cache-control": "max-age=600",
    });
    res.end(readFileSync(file ?? join(DOCS_OUT, "404.html")));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits: (path) => seen.filter((seenPath) => seenPath === path).length,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
