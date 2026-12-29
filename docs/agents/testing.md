# Testing

## Testing

Vitest across `packages/api`, `packages/auth`, `packages/db`, `packages/infra`,
`packages/overlay-kit`, `apps/web`, `apps/server` — run `bun run test`.
The shared CI gate also runs `bun run recovery:check`: local-only schema/data
export and restore with synthetic records, exact comparisons and foreign-key checks.
Coverage packages run serially to avoid concurrent cleanup of Vitest's shared cache.
Key suites: `packages/api/src/services/__tests__/` (tokens, timer-service, task-service,
twitch-auth), `packages/api/src/routers/__tests__/` (timer-logic, config build/flatten/
round-trip, aliases), `apps/web/src/lib/__tests__/` (timer-utils, task-utils, theme-presets,
config-types, rate-limiter, irc-client, irc-sanitize, server-session, trpc-errors,
api-origin, auth-proxy, bot-session, alias-rows, demo-session, auth-lapse, and trpc-client:
the real `/rpc` client and QueryClient over a stubbed `fetch` with fake timers, counting what a
lapsed dashboard sends; derived-state runs the React Compiler's `validateNoSetStateInEffects`
over components that adjust state during render instead of copying a prop in an effect,
`ColorInput` and `SecretUrlRow` so far), `apps/server/src/lib/__tests__/` (logger
redaction), `packages/auth/src/__tests__/has-owner.test.ts`,
`packages/auth/src/__tests__/create-auth.test.ts` (drives the REAL `createAuth()`: owner
claim, linking refused, owner tokens dropped, openid-only scope, disabled paths plus a
pinned list of every still-routed endpoint (a better-auth bump that adds a route fails
there), the full Twitch OAuth callback with a stubbed token endpoint (first sign-in
claims; a second account redirects to `?error=instance_claimed` — the hook's APIError
must carry `code`, better-auth ≥1.7 reads `body.code`), `DEV_LOGIN` gate, session IP/UA
and expired-session purge),
`packages/db/src/migrations/__tests__/` (data migrations run in sql.js),
`packages/db/src/__tests__/` (`defaults.test.ts`: the frozen column defaults, current
wordings and legacy lists agree key for key, no legacy wording equals a default, every
timer status has a phase label; `provision.test.ts`: `provisionSingletonRows` over real
drizzle + sql.js with every migration applied — one batch, one row per singleton table,
idempotent, tokens never rotate).
**React Compiler gate** (`apps/web/src/lib/__tests__/react-compiler.test.ts`): with
`reactCompiler: true`, Next runs babel-plugin-react-compiler at panicThreshold "none", so a
component it can't compile ships unmemoized with no build, lint or CI signal. The test runs
that plugin with the options Next builds for a production client bundle
(`getReactCompilerLoader`), through Next's own Babel (`next/dist/compiled/babel/*`, no new
dependency), over every `apps/web/src` module; its memo slot counts match the Turbopack
chunks. It fails on a CompileError, CompileSkip or PipelineError outside the exact `ALLOWED`
map (file → function), on any `'use no memo'` (a module-level one logs success yet ships
uncompiled), and when an allowed function compiles again, so the list only shrinks; it is
empty (every client function compiles). Two shapes compiler 1.0.0 can't lower: a `try` without
a `catch` or with a `finally` (use a promise chain, as BotConsole's `runDockCommand` does), and
a rest-parameter arrow declared inside a render-time `.map` (hoist it to module scope). The
compiler is pinned exactly in apps/web (react.dev's advice without strong test coverage), so a
bump is its own PR that this re-checks. Revisit it if `experimental.turbopackRustReactCompiler`
is ever turned on.
**Browser end-to-end** (`packages/e2e`, `bun run e2e`): Playwright drives the real stack — the
api worker from source and the web worker from its built bundle (`bun run build:worker` in
apps/web first), both in local workerd on 127.0.0.1:3000/3001 over a fresh local D1 with every
migration applied (`src/boot-api.ts`, `src/boot-web.ts`; the api runs behind `src/api-entry.ts`, the
real app plus test-only knobs production never has: the `e2e-delay` cookie that slows named
procedures, `/__e2e/delay` (PUT the same list to slow them on every request, DELETE to stop;
`setApiDelay`, for server calls that forward no cookie, like `user.hasOwner`), a
`/__e2e/requests` tally, and `/__e2e/bot-account` (POST seeds a fake connected
bot account, DELETE removes it; `setBotAccount` in `tests/helpers.ts`)), signed in through the `DEV_LOGIN`
bypass with a fixed test secret. One worker and serial specs (single-owner instance, one
database). Spec files are numbered and run in order: `00-first-run` sees the fresh database
(`/` a real 307 to the claim page, then the first dev-login claims the instance and `/setup`
answers a real 404), then `10-smoke` (incl. an
inline handler injected into an overlay being refused by the CSP, and an unknown URL: 404,
one `<title>`, the heading and a link home, with no CSP violation),
`15-landing` (the viewer landing: claimed notice + deploy link, docs links, no `/rpc`, the
finished landing in the first HTML response and no painted skeleton frame on a hard load; the
owner's `/` a real 307 to `/dashboard`),
`20-dashboard` (incl. the stats strip counting a finished task without a reload), `22-progressive` (a fast hard load of `/dashboard` or `/dashboard/bot`
paints no placeholder at the same request cost, even with every procedure slowed to a
production-like 300ms; a slowed procedure shows only the placeholders
of the sections or cards that read it, from the same one batch; a Bot settings sub-page switch
costs no api request; a 2s `config.get` sends the Theme Center's first byte inside 1.5s with
its `StylesSkeleton`, which fills in from the same batch), `25-setup-checklist` (confirm/revert a step, Finish later), `27-bot-page-handoff` (seeds a
bot account, then removes it: the widget / dock choice in the checklist and the Run the bot
card, one named URL row, arrow keys, the remembered pick, Open/Reset for the chosen view, axe
on the connected Overview, phone width), `30-timer` (Pomodoro start/stop, each one `/rpc`
request with no `timer.get` re-read after its answer and Stop's stats refetch still firing, and
the ticking timer overlay; phase labels
come from `@dirework/api/config-defaults`), `40-theme-center`, `50-bot-settings`,
`55-bot-dock` (`/bot/<token>?view=dock` renders the dock; the default view is the blank widget; a
button click sends one `bot.ingest` as the broadcaster, with getSession/ingest stubbed and the
IRC socket held by `routeWebSocket`; on the REAL lease, a second page stands by, Take over
moves the chat, the old page's next relay drops it to standby, closing the holder frees the
lease, a page that crashes after claiming the chat comes back from the `(bot)` error
boundary's restart still holding it (one lease id per page load), and the dashboard chip
reads "Bot offline" / "Bot connected"),
`60-token-reset` (the old overlay URL blanks), `70-sign-out` (sign-out locks the dashboard;
an open dashboard whose session cookie is cleared sends no `/rpc` request for 30 s and shows
exactly one "Your sign-in expired" toast whose Reload lands on `/`), `80-a11y`, `85-docs-a11y` (axe,
zero violations of WCAG 2.0/2.1/2.2 A+AA and best practices, over the docs static export
`apps/fumadocs/out` that verify.yml's `docs` job builds first; dark + light, desktop + phone; skips locally
without the export, or when the export is older than the docs sources; every page in the export's
sitemap, the 404 page, and the open sidebar, TOC popover and search dialog), `86-docs-search`
(opening docs search requests the index before a key is typed, and the first query reads it from
the HTTP cache: one download), `87-docs-export` (no browser for most checks: the page lists in
content, nested `meta.json`, sitemap and sidebar agree; every internal href and `#anchor`
resolves; unique whitespace-free ids; `target=_blank` has `noopener`; repo links start with
`BRAND.links.repo`; img alt; one title, canonical and 1200×630 og:image per page; robots and
`llms-full.txt`; the legal pages' "Last updated"; the Deploy to Cloudflare badge's href, alt and
self-hosted image), `90-mobile`. The docs specs serve the export with `tests/docs-export.ts`,
which sends GitHub Pages' `max-age=600` and counts the requests that reach it
(`DIREWORK_DOCS_OUT` points them at another export); `bun run e2e:docs` runs just them
(`packages/e2e/docs.config.ts`, no worker boot). Every
spec passes when run twice in a row, because CI retries run immediately against the same
database. Two projects: `chromium` runs all but `90-mobile`; `mobile` (Pixel 7) runs only
`90-mobile` (no horizontal scroll, hamburger nav). `80-a11y` scans with axe-core against
WCAG 2.0/2.1/2.2 A and AA (2.2 adds `target-size`), fails on serious/critical violations,
lists moderate/minor ones as `axe (non-blocking)` annotations, attaches the full JSON, and
runs under reduced motion (the entrance fade otherwise skews measured contrast). It covers,
in BOTH themes (`pinTheme` sets next-themes' localStorage key): the landing, the 404 page, every dashboard,
Theme Center and Bot settings page, the overlays and bot widget (over a dark scene, as OBS
shows them) and the dock; the open states — account menu opened from the keyboard (its
item focused), Task board options, a row's ⋯ menu, the Clear all confirm, Theme options,
the unsaved-changes guard, the side live preview; every page plus the open hamburger nav at
Pixel 7 width (inside the `chromium` project); that every Tab stop on the dashboard, Theme
Center and the Bot Overview, Commands and Replies pages shows a focus indicator (outline or ring; ring colors are held to ≥
3:1 by `tokens-contrast.test.ts`); and that reduced motion leaves no animation running.
`/setup` is scanned (both themes) in `00-first-run`, the only spec that sees it. No page
skips a rule (the Bot settings usage lines that once measured 4.37:1 are full
`text-muted-foreground` now). Shared
helpers in `tests/helpers.ts`: `signIn`, `confirmDialog`, `revealSecretUrl`, `pinTheme`,
`expectNoSeriousViolations(page, name, { theme })`, and `watchCsp` + `expectNoCspViolations`
(every `securitypolicyviolation` from any frame, across navigations; `10-smoke`,
`20-dashboard`, `30-timer` and `55-bot-dock` hold the landing, the dashboard, both overlays
and the bot dock and widget to none). While zod is still in every page's bundle, `watchCsp`
sets zod's `jitless` before page scripts run: zod's caught `Function("")` probe would
otherwise report a refused eval on every load. Specs use roles
and labels, never CSS classes. Runs in `verify.yml` after the smoke check, so a PR and a
deploy are gated the same way; the Playwright report uploads on failure.
verify's `run-e2e` input (default `true`) skips the suite, never the build: docs deploys pass
`false`, and deploy.yml's `skip_e2e` dispatch input (hotfix only) passes `!skip_e2e`. The
Chromium download is cached on `hashFiles('bun.lock')` (which pins `@playwright/test`); a cache
hit installs only its system libraries (`e2e:install-deps`).
`packages/auth/vitest.config.ts` aliases `cloudflare:workers` to a stub, and
`packages/auth/src/__tests__/stubs/test-db.ts` gives real drizzle over sql.js with every
migration applied (only `createDb` is mocked).
`packages/api/src/__tests__/app-router.test.ts` drives the REAL `appRouter` via
`createCaller` (auth, owner authorization, validation, DB effects, error
mapping). This works because `packages/api/vitest.config.ts` aliases
`cloudflare:workers` to a stub — without it, any chain touching
`@dirework/env/server` can't load under Node and router tests degrade into
schema-only checks.
Anything whose correctness depends on SQL predicates or indexes (guarded UPDATEs,
`NOT EXISTS`, unique/expression indexes) runs against real SQLite via `createSqliteDb` in
`packages/api/src/__tests__/helpers/sqlite-db.ts` (drizzle-orm/sql-js with every migration
applied; it emulates `db.batch` as a transaction and patches drizzle 0.45's sql-js
relational mapper) — see `packages/api/src/__tests__/bot-ingest.test.ts` and
`packages/api/src/services/__tests__/task-service.sqlite.test.ts`. Mocks ignore predicates.
New pure functions → extract to testable modules + add tests. **Never assert on
an object literal the test itself constructed** — that passes with the
implementation deleted; drive the real function instead.
