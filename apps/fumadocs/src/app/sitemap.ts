import type { MetadataRoute } from "next";

import { BRAND } from "@dirework/overlay-kit";

import { getPagesInSidebarOrder } from "@/lib/source";

const BASE = BRAND.links.docs;

// Static export → emit sitemap.xml at build for the GitHub Pages site.
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  // Sidebar order, so the sitemap lists pages the way a reader meets them.
  const docs = getPagesInSidebarOrder().map((page) => ({
    url: `${BASE}${page.url}`,
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }));

  return [{ url: BASE, changeFrequency: "weekly", priority: 1 }, ...docs];
}
