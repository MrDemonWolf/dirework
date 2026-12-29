# Architecture

## Architecture (Cloudflare)

Two workers + one D1 database, deployed via **Alchemy** (`packages/infra/alchemy.run.ts`):

- **`dirework`** (web) — Next.js 16 via OpenNext (`@opennextjs/cloudflare`). Dashboard,
  Theme Center, bot settings, overlays, bot console page.
- **`dirework-api`** (server) — Hono worker. Mounts better-auth (`/api/auth/*`), tRPC
  (`/trpc/*`), bot OAuth (`/api/bot/*`), `/health`.
- **`dirework-db`** — D1 (SQLite). Migrations in `packages/db/src/migrations`, applied by
  Alchemy on deploy.

**Same-origin proxy (load-bearing):** auth cookies are host-only on the web origin (no
cross-subdomain cookies), so they never reach the api worker directly. Note that
`workers.dev` is a public suffix, so every worker under `<account>.workers.dev` is
**same-site**: SameSite=Lax is not a CSRF boundary between them. The api worker's
`/trpc/*` JSON-only guard (`apps/server/src/lib/require-json.ts`, 415 otherwise) is — it
forces a CORS preflight that only the web origin passes. **Every** web→api hop is a
**route handler**, never a `next.config` rewrite: `/rpc/*` → api `/trpc/*`
(`apps/web/src/app/rpc/[...path]/route.ts`, `proxyRpcToApi`) and the OAuth routes
`/api/auth/*`, `/api/bot/*` (`apps/web/src/app/api/{auth,bot}/**/route.ts`, `proxyToApi`),
all via `lib/auth-proxy.ts` (streamed bodies, `redirect: "manual"`). A rewrite follows
upstream 3xx internally and drops the redirect's Set-Cookie (silently breaking the OAuth
callbacks), and it cannot add per-request headers — which the proxy must:
**signed client IP.** On the web→api hop the api worker's CF-Connecting-IP is the web
worker's egress, so the proxy (and the SSR fetches in `lib/server-session.ts`, via
`stampForwardedClient`) forwards the browser's own CF-Connecting-IP in
`x-dirework-client-ip` plus `x-dirework-client-ip-sig` = HMAC-SHA256 under
`PROXY_SECRET` (`@dirework/api/proxy-identity`; client-supplied copies are always
stripped). The api trusts the forwarded IP only when the HMAC verifies. The browser only
ever sees the web origin for authenticated traffic (sameSite lax cookies). Public
token-authenticated traffic (overlay polling, bot page) goes DIRECT to the api worker via
`publicTrpc` (no cookies) to avoid double-hop request burn on the free tier.

**Per-request factories, no module singletons** (Workers isolate per request):
`createDb()` (packages/db), `createAuth()` (packages/auth), `createContext({ context })`
(packages/api). Never add module-level db/auth/EventEmitter state.

## Monorepo Structure

Turborepo + Bun workspaces (catalog for shared versions). All packages ESM.

```
apps/web           → Next.js 16 on Workers via OpenNext, port 3001 (dev)
apps/server        → Hono API worker, port 3000 (dev)
apps/fumadocs      → Fumadocs documentation site, port 4000 (GitHub Pages)
packages/api       → tRPC routers + services + bot command logic
packages/auth      → Better Auth (Twitch OAuth) — createAuth() factory
packages/db        → Drizzle ORM schema + createDb() (drizzle-orm/d1) + migrations
packages/env       → cloudflare:workers bindings (server), t3-env (web)
packages/infra     → Alchemy IaC (both workers + D1)
packages/fonts     → self-hosted UI woff2 files (Montserrat, IBM Plex Sans/Mono) both apps load via next/font/local; no code
packages/overlay-kit → pure overlay geometry (squircle path), clock formatting, task status/tint rules, `BRAND` copy plus the project URLs and owner (`BRAND.links` repo/docs/support, `BRAND.owner`; `project-urls.test.ts` keeps them from being re-typed in either app or infra), the `BRAND_MARK` logo geometry (web header, docs `BrandMark`, share card; `brand-mark.test.ts` holds both favicons to it) and `DEMO_SESSION` demo data, shared by web overlays and docs mocks; zero runtime deps. Subpath `./share-card` (`ShareCard`, its only JSX, `react` peer) is the one OG card both apps render
packages/e2e       → Playwright browser tests: both workers in local workerd over a fresh local D1 (CI gate)
packages/config    → Shared TypeScript configuration
```

## Tech Stack

- **Next.js 16** (App Router) with React 19, React Compiler (pinned exactly; bailouts gated by
  `react-compiler.test.ts`, see Testing), typed routes, OpenNext on Workers
- **Hono** API worker with `@hono/trpc-server`
- **tRPC v11** — `httpBatchLink` to same-origin `/rpc` (authed) + `publicTrpc` direct to the api worker (public); server renders prefetch with `httpBatchStreamLink` (`lib/server-trpc.ts`)
- **TanStack React Query** (polling via `refetchInterval`)
- **Better Auth** with Twitch social provider (30-day sessions, sqlite adapter)
- **Drizzle ORM** on **Cloudflare D1** (`drizzle-orm/d1`, drizzle-kit `d1-http`)
- **Tailwind CSS v4** + shadcn/ui (base-lyra) + Lucide icons
- **Alchemy** infrastructure-as-code; **GitHub Actions** CI/CD
- **Fumadocs** with its built-in static search (ZBSearch, fumadocs-core's successor to Orama). The
  dialog's chunks load after hydration (fumadocs' `preload`); the ~1.4 MB index loads when the
  dialog first opens (`components/search.tsx`), never on a page view. Screenshots are lossless WebP
  imported from `src/assets/screenshots` (never `public/`), held by
  `packages/infra/__tests__/docs-images.test.ts`. Docs a11y
  glue: `components/docs-page.tsx` (TOC slots in named `<nav>`s; Fumadocs renders `<main>`),
  `lib/rehype-a11y.ts` (code-block region names, task-list checkbox labels), GitHub
  high-contrast shiki themes in `source.config.ts`. `src/mdx-components.tsx` registers
  `Steps`, `Tabs`, `Accordions`, `TypeTable` and `<DeployToCloudflare />`
  (`components/deploy-to-cloudflare.tsx`: Cloudflare's badge self-hosted from `src/assets`, so the
  docs make no third-party request; href built from `BRAND.links.repo`), so pages use them
  without an import. Every page ends in "Edit on GitHub" (`docs-page.tsx`); `app/not-found.tsx`
  renders the 404 inside `<main id="nd-page">` (the skip link's target). A `<Tab>` label may hold
  at most one space: fumadocs-ui 16.17.9 dashes only the first, so a second leaves whitespace in
  the tab's id (critical axe `aria-valid-attr-value`; `87-docs-export` fails on it). The sidebar
  (`content/docs/meta.json`) groups pages as Deploy / Set up your stream / Chat / Help /
  Contribute / Legal; `deployment/` is a folder whose `index.mdx` keeps `/docs/deployment` and the
  anchors the app and README deep-link (`#quick-start`, `#recovering-an-instance-someone-else-claimed`,
  `#free-plan-limits`, `#updating-your-instance`)
- **TypeScript 7** (native `tsc`) strict everywhere; **Vitest** for tests

## Code Patterns

### Imports & Aliases

Web app: `@/` → `apps/web/src/`. Internal packages: `@dirework/api`, `@dirework/auth`,
`@dirework/db`, `@dirework/env`. Shared config types/constants come from
`@dirework/api/config-shared` — do NOT re-declare them in the web app (audit M3/M4).

## Environment Variables

Server worker bindings (typed via `packages/env/env.d.ts` from `alchemy.run.ts`):
`DB` (D1), the four rate-limit bindings (`RL_AUTH`, `RL_BOT`, `RL_TOKEN`, `RL_OVERLAY`),
`CORS_ORIGIN`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `PROXY_SECRET`, `TWITCH_CLIENT_ID`,
`TWITCH_CLIENT_SECRET`, `DOCS_URL`, plus dev-only `DEV_LOGIN` (gates the Twitch-less
`POST /api/auth/dev-login` owner-session bypass — never set in production) and
`DEV_LOGIN_SECRET` (the per-run `x-dev-login-secret` that endpoint requires, generated and
printed by `alchemy.run.ts` in dev, "" otherwise — the dev servers listen on every interface). Web worker:
`NEXT_PUBLIC_SERVER_URL`, `BETTER_AUTH_URL`, `PROXY_SECRET` (runtime binding read via
`process.env`, never `NEXT_PUBLIC_`), `DOCS_URL` (the landing page's docs links; same
value as the api worker's), optional `PRIVACY_POLICY_URL` /
`TERMS_OF_SERVICE_URL`, and build-time `NEXT_PUBLIC_DEV_LOGIN` (shows the dev-bypass button).
Deploy also needs the GitHub secrets `ALCHEMY_STATE_TOKEN` and `PROXY_SECRET` (see CI/CD).
`NEXT_PUBLIC_SERVER_URL` is **local-only** — Alchemy injects it in production; never set
it as a GitHub variable. `SKIP_ENV_VALIDATION=true` bypasses t3-env during CI/build and
is baked into the `check-types` scripts so a fresh clone can type-check.
