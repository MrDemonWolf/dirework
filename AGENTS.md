# AGENTS.md

## Project Overview

Dirework is a Pomodoro timer and task list with Twitch chat integration for co-working
and body-doubling streams. Single-user per instance, one deploy per streamer. Runs
entirely on **Cloudflare Workers + D1** (free plan, no Durable Objects). Streamers login
with Twitch, connect a bot account, configure OBS overlays, and viewers interact via chat
commands.

Two Workers and one D1 database: `dirework` (Next.js 16 on OpenNext, `apps/web`) and
`dirework-api` (Hono, tRPC, better-auth, `apps/server`), deployed by Alchemy. `apps/fumadocs`
is the docs site on GitHub Pages. Shared code is in `packages/`.

## Read before you edit

This file is loaded into every session, so it holds only what every task needs. Before you
change an area, read its file. Put new detail there too, and update it in the same change.

| Area | File |
| --- | --- |
| Workers, web-to-api proxy, monorepo layout, stack, environment variables | [architecture](docs/agents/architecture.md) |
| SSR prefetch, shell hold, loading states, hydration, providers | [rendering](docs/agents/rendering.md) |
| Poll intervals, reload after a deploy, expired sign-in | [polling](docs/agents/polling.md) |
| Bot page, chat commands, aliases, chat lease, moderation | [bot](docs/agents/bot.md) |
| tRPC, services, tasks, timer stats, validation, rate limits | [api](docs/agents/api.md) |
| Schema, migrations, frozen defaults | [database](docs/agents/database.md) |
| Sign-in, owner claim, bot OAuth, sessions | [auth](docs/agents/auth.md) |
| OBS overlays, text fitting, style defaults | [overlays](docs/agents/overlays.md) |
| Theme Center, dashboard, Bot settings, tokens, reusable components | [frontend](docs/agents/frontend.md) |
| Logs, telemetry, crash reports, health checks | [observability](docs/agents/observability.md) |
| Unit, SQLite and browser tests, React Compiler gate | [testing](docs/agents/testing.md) |
| Workflows, dependency pins, deploy, Deploy to Cloudflare button | [ci-cd](docs/agents/ci-cd.md) |

Why past choices were made: [decisions](docs/decisions/). Everything else:
[documentation map](docs/README.md). Component specs: [design-system](design-system/README.md).

## Commands

```bash
bun run dev           # Alchemy dev: api worker :3000 + web :3001 + local D1 (migrations applied) + docs :4000
bun run dev:web       # Web app only (standalone Next dev :3001; API comes from `bun run dev` or a deployed origin)
bun run build         # Build all apps
bun run check-types   # TypeScript type checking across all packages
bun run test          # Vitest unit tests across all packages
bun run e2e           # Playwright browser tests (build the web worker first; see Testing)
bun run db:generate   # Generate a Drizzle migration from schema changes
bun run deploy        # Alchemy deploy (both workers + D1); CI does this on main
bun run destroy       # Tear down the Cloudflare deployment
```

Local env lives in `packages/infra/.env` (+ mirrored `apps/server/.env`,
`apps/web/.env`); see `packages/infra/.env.example`.

## Working rules

- `main` is production and deploys on push. Work on a branch and open a pull request.
- Look for an existing component, helper, constant or token before writing one
  ([frontend](docs/agents/frontend.md) lists them). Add a dependency only when the platform and
  the installed packages can't do the job.
- Regenerate `bun.lock` with the pinned Bun: `bunx bun@1.3.14 install`.
- Never edit generated files. Change `design-system/tokens.json`, then run `bun run tokens`.
- Before you finish, run `bun run lint`, `bun run check-types` and the tests of each package
  you changed. For UI changes, also run `bun run e2e`.

## Writing

For docs, UI copy, commits and pull requests: lead with what the reader can do. Use plain words
and short sentences. Name the feature and the number. Skip hype, filler and emojis, and state
limits plainly.

## Code Review Rules

Reviewers (Codex `@codex review`, humans) check every PR against these. Each rule
is explained in the matching `docs/agents/` file. Flag a violation as P1 unless noted.

**Free-tier cost budget (Cloudflare Workers free plan + D1).** This deploy must stay
free, so anything that multiplies requests or rows read is a bug, not a style nit:

Free-tier deployment remains supported; no required feature may depend on a paid plan.
Included account-wide quotas still bound usage, so support is not an unlimited-uptime
promise. Infrastructure resource additions require a budget review; the infra tests pin
the default app to two workers, one D1 database and the existing rate-limit bindings.

- No new polling, and no faster interval for an existing poll. Every cadence lives in
  `apps/web/src/lib/poll-intervals.ts`; a change there needs a stated request-budget
  reason. Dashboard queries, and the OBS live preview's iframe (`?preview=1`), must keep
  stopping when the tab is hidden; only an OBS source polls in the background. The approved
  bot-page cadences are the lease heartbeat (`BOT_HEARTBEAT_MS`, 2 min): one Worker request
  and one D1 write per open bot page, 30/hour, ≤720/day for a page open around the clock
  (standby pages: the request, no write); the chat-token revalidation
  (`REVALIDATE_INTERVAL_MS`, hourly: 24/day per running page); and the no-bot-account poll
  (`NOT_CONFIGURED_POLL_MS`, 60s: ≤1,440/day per page parked without a bot account). The
  footer's version check (`VERSION_CHECK_MS`, 5 min) runs in the signed-in owner's visible
  tab only: ≤12/hour, nothing from a hidden tab, a stale tab or a viewer.
- No Workers cron triggers, Durable Objects, Queues, or other paid/metered bindings.
  Prefer doing housekeeping lazily on an existing write path (like
  `purgeExpiredDoneTasks`) or once per deploy (`packages/infra/post-deploy.ts`). A
  GitHub Actions schedule (`uptime.yml`) is not a binding, but it spends Worker requests:
  state the daily count.
- No query on a poll path (overlay, dashboard list, bot ingest) that can scan a whole
  table. New predicates need an index, and the EXPLAIN QUERY PLAN tests must cover them.
- No extra round trips per chat line or per poll (a second D1 query, an extra Worker
  hop, a Twitch call). Public token-gated traffic goes direct to the api worker via
  `publicTrpc`, never through the web proxy.
- Writes on hot paths only when they change something (guarded UPDATEs, `NOT EXISTS`).
- Both Worker bundles stay under `WORKER_BUDGET_KIB` (`packages/infra/bundle-budget.ts`,
  1600 KiB gzip), a growth ratchet and cold-start proxy (Cloudflare's own size limit is
  64 MiB uncompressed), and under `STARTUP_FAIL_MS` (`packages/infra/startup-check.ts`,
  500 ms of local startup CPU, half Cloudflare's 1 s limit); raising either needs a stated
  reason.

**Invariants that must not regress:**

- Migrations are expand-only: never drop or rename a column or index that the
  currently deployed worker still uses, and never edit an applied migration.
- Every owner-facing procedure uses `ownerProcedure`; no procedure returns
  `accessToken` / `refreshToken`; the owner's own Twitch tokens are never stored.
- Pages hand client components only the projected `ServerSession`, never better-auth's
  session body or its `session.token` (Authentication).
- No module-level db/auth/state in workers; use the per-request factories.
- Logs and telemetry never include request bodies, query strings, tokens, error
  messages, or SQL (`logger.ts`, `telemetry.ts`).
- Style values reaching overlay CSS go through the allowlist schemas in
  `config-shared.ts`; chat text is bounded in UTF-8 bytes, not characters.
- The web CSP (`cspDirectives` in `apps/web/next.config.ts`) keeps `script-src-attr 'none'`,
  so no markup may carry an inline event-handler attribute (`onload=`, `onerror=`, or one
  set with `setAttribute("on…")`): use React props or `addEventListener`.
  `security-headers.test.ts` pins the directive.
- Browser traffic that goes web-to-api is proxied by a route handler (`auth-proxy.ts`),
  never a `next.config` rewrite. Server-side renders call the api directly with a
  signed client identity (`lib/server-session.ts`, `stampForwardedClient`) — including
  tRPC prefetches (`lib/server-trpc.ts`), never via `/rpc`; routing them through a
  route handler would add a Worker hop per render.
- Bug fixes come with a test that fails without the fix; SQL-dependent behavior is
  tested against real SQLite (`createSqliteDb`), not mocks.
- Each route's first-load client JS stays within its `CLIENT_JS_BUDGETS_KIB` entry
  (`packages/infra/client-budget.ts`). Raising one needs a stated reason in the PR; a PR
  that shrinks a route lowers its budget to about 3% over the new size.
- Web components compile under the React Compiler: no `'use no memo'`, the `ALLOWED` map
  in `react-compiler.test.ts` only shrinks, and `babel-plugin-react-compiler` stays an
  exact pin.

**Not worth flagging:** formatting and import order (Biome enforces them), and
generated files (`apps/web/public/fonts/*`, migration snapshots, `wrangler.jsonc`).

## README Convention

The README follows the MrDemonWolf format (see `mrdemonwolf/fluffboost` for reference).
Section order: Title with tagline, Description, Features, Getting Started, Usage, Tech
Stack, Development (Prerequisites, Setup, Scripts, Code Quality), Deployment, Project
Structure, License badge, Contact, Footer. No emojis. Bold feature names. Aligned tables.
Code blocks with language tags.
