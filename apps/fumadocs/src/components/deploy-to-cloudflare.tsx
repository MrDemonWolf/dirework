// Cloudflare's official "Deploy to Cloudflare" button, linking to Cloudflare's deploy page for
// this repository. That page copies the repo into the reader's GitHub account, creates the D1
// database and deploys both Workers (beta; docs/deployment/one-click explains it). The badge is
// Cloudflare's own artwork, self-hosted in src/assets and imported, so the export ships one
// hashed copy and a page view never requests deploy.workers.cloudflare.com/button.
// mdx-components.tsx registers it, so MDX pages write <DeployToCloudflare /> with no import.

import Image from "next/image";

import { BRAND } from "@dirework/overlay-kit";

import badge from "@/assets/deploy-to-cloudflare.svg";

/** Cloudflare's deploy page for this repository, in the form Cloudflare's own snippet uses. */
export const DEPLOY_TO_CLOUDFLARE_URL = `https://deploy.workers.cloudflare.com/?url=${BRAND.links.repo}`;

/**
 * The badge as a link. It opens a new tab like every external docs link, says so to screen
 * readers, and keeps its own size in prose (`not-prose`). `data-deploy-button` lets tests find
 * every copy of it.
 */
export function DeployToCloudflare({ className }: { className?: string }) {
  return (
    <a
      href={DEPLOY_TO_CLOUDFLARE_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-deploy-button=""
      className={`not-prose inline-flex shrink-0 rounded-[5px] transition-opacity hover:opacity-90 ${className ?? ""}`}
    >
      <Image src={badge} alt="Deploy to Cloudflare" width={184} height={39} unoptimized />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
