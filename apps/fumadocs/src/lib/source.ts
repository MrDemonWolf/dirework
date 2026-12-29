// Fumadocs content source for the docs site: the `/docs` page tree plus helpers for the
// per-page Open Graph image route, the sitemap and the `llms-full.txt` export.

import { BRAND } from "@dirework/overlay-kit";
import { flattenTree } from "fumadocs-core/page-tree";
import { type InferPageType, loader } from "fumadocs-core/source";
import { docs } from "fumadocs-mdx:collections/server";

// See https://fumadocs.dev/docs/headless/source-api for more info
export const source = loader({
  baseUrl: "/docs",
  source: docs.toFumadocsSource(),
  plugins: [],
});

type DocsPage = InferPageType<typeof source>;

/**
 * Path of a page's generated Open Graph image. `segments` feeds the `og/docs/[...slug]` route's
 * static params; `url` goes into the page's metadata.
 */
export function getPageImage(page: DocsPage) {
  const segments = [...page.slugs, "image.png"];

  return {
    segments,
    url: `/og/docs/${segments.join("/")}`,
  };
}

/**
 * Every docs page in sidebar order (meta.json, folders index first: the order of the sidebar
 * and the previous/next links), for the outputs that list pages. `getPages()` alone is file
 * order. A page no meta.json lists still has a URL, so it follows at the end.
 */
export function getPagesInSidebarOrder(): DocsPage[] {
  const listed = flattenTree(source.getPageTree().children).flatMap(
    (item) => source.getNodePage(item) ?? [],
  );
  const seen = new Set(listed.map((page) => page.url));
  return [...listed, ...source.getPages().filter((page) => !seen.has(page.url))];
}

/**
 * A page as plain Markdown, concatenated into `llms-full.txt`: a `# Title (URL)` heading with
 * the page's public URL, then the processed body.
 */
export async function getLLMText(page: DocsPage) {
  const processed = await page.data.getText("processed");

  return `# ${page.data.title} (${BRAND.links.docs}${page.url})

${processed}`;
}
