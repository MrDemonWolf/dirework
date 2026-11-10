// `/llms-full.txt`: every docs page as Markdown in one file, in sidebar order, each under a
// `# Title (URL)` heading (lib/source.ts). Rendered once at build for the static export.

import { getLLMText, getPagesInSidebarOrder } from "@/lib/source";

export const revalidate = false;

export async function GET() {
  const scanned = await Promise.all(getPagesInSidebarOrder().map(getLLMText));

  return new Response(scanned.join("\n\n"));
}
