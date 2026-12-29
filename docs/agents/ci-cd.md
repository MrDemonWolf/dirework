# CI/CD and deployment

## CI/CD

**All actions are SHA-pinned** (with a trailing `# vN` comment); Dependabot moves the
pins (codeql-action init/analyze are grouped so they share one SHA). Every workflow
declares minimal `permissions`. Dependabot's `bun` ecosystem does edit the root
`catalog` pins, but it bumps packages one at a time, so a family that must move in
lockstep needs a Dependabot group (or a hand bump). `@trpc/*` is pinned exactly in the
catalog and grouped as `trpc` in `.github/dependabot.yml` — `@trpc/client` requires an
exact matching `@trpc/server`, and a lone bump leaves a nested, skewed copy.

`@opennextjs/cloudflare` (apps/web) and `next` (apps/web and apps/fumadocs) are pinned
exactly and move together: Next 16.4 reads `.next/server/preview-props.json` at runtime,
which OpenNext only bundles from 1.20.12 (under 1.20.9 every request threw
`Unexpected loadManifest(...)` in production; `smoke:worker` now catches that class), and
OpenNext 1.20.16 requires Next ≥16.4.5 (the Nov 3 security release). Bun only warns on an
unmet peer, so `packages/infra/__tests__/next-opennext.test.ts` holds the pair in bun.lock:
one `next` copy, the exact version both apps pin, inside the `next` peer range of the
resolved adapter and its `@opennextjs/aws`. OpenNext ≥1.20.10 pulls `@opennextjs/aws` →
`@node-minify/core@9.0.2`, which pins `glob@10.3.3` (GHSA-5j98-mcp5-4vw2, high). That
advisory is ONLY the glob CLI's `-c/--cmd` shell injection; node-minify uses glob as a
library at build time and never runs its CLI, so `audit:dependencies` ignores exactly
that one id (`--ignore=GHSA-5j98-mcp5-4vw2`) — every other advisory still blocks. No
safe override exists: Bun 1.3.x (the CI pin) ignores nested `overrides`, and a top-level
`glob` override would force OpenNext's own `glob@^13` down to 10. Drop the ignore once
an upstream release stops pulling `glob@10.3.3`, or once CI's Bun honours nested
overrides (`"@node-minify/core": { "glob": "10.5.0" }` works on Bun 1.4).

`lucide-react` has one pin, the default catalog (`^1.x`), shared by apps/web and
apps/fumadocs; fumadocs-ui 16.17 depends on `^1.50.0`, so all three resolve one copy.
fumadocs-core takes lucide-react as an optional peer, so if the docs app's lucide ever
resolves differently from fumadocs-ui's, Bun installs two fumadocs-core copies and
`source` no longer type-checks against fumadocs-ui's `LoaderOutput`
(`docs/[[...slug]]/page.tsx`). Until 16.17 the docs needed a named `catalog:fumadocs` pin
on fumadocs-ui 16.5's `^0.563.0`; if the default catalog and fumadocs-ui's lucide range
part again (say the web app moves to a lucide major first), give the docs that pin back.
The fumadocs packages move together too: fumadocs-ui pins fumadocs-core exactly and
fumadocs-mdx requires a minimum fumadocs-core, so they are grouped as `fumadocs` in
`.github/dependabot.yml`. lucide 1.x dropped brand icons; brand glyphs are inline SVG
components (`apps/web/src/components/icons/`, `apps/fumadocs/src/components/icons/`).

- `.github/workflows/verify.yml` — **the single verification pipeline**
  (install → dependency audit → design-token drift check → lint → check-types →
  test:coverage → build), called via `workflow_call`. CI and deploy both use it, so the
  deploy gate cannot drift from the PR gate. It runs three
  jobs in parallel, `checks` (audit, lint, tokens, types, coverage, recovery drill), `docs`
  (docs export, its browser specs, the Pages artifact) and `workers` (both bundles, their
  budgets, the smoke check, the app's browser suite), behind a last job named `verify`. That
  name is the required check on `main` (`ci / verify`), so keep it, and add every new job to
  its `needs`. `run-build: false` skips `docs` and `workers`; `run-e2e: false` skips only the
  browser specs (see Testing); `upload-docs` uploads the docs export for Pages.
  `audit-blocking` (default `true`): ci.yml keeps the default, so PRs/pushes FAIL on
  high advisories; deploy.yml and deploy-docs-to-pages.yml pass `false`, so the audit
  still runs but only emits a `::warning::` annotation (`continue-on-error`) — an
  advisory published today must never block a revert or hotfix. A test in
  `packages/infra/__tests__/workflow-security.test.ts` pins this split.
  The web app is built with `build:worker` (static share card + version.json + OpenNext build +
  static-assets cache population) — the exact script Alchemy runs at deploy — so that
  pipeline fails here, not after migrations are applied. Then `smoke:worker`
  (`apps/web/scripts/smoke-worker.mjs`)
  boots that bundle in local workerd with Alchemy's compatibility date and flags and
  requires 200 from routes that need no api (`/api/version`, `/version.json`, both overlays,
  the bot page): a bundle can build and still throw on every request (Next 16.4 under OpenNext
  1.20.9 did, in production — `Unexpected loadManifest(...preview-props.json)`). Between
  `build:worker` and `smoke:worker`, `packages/infra/bundle-budget.ts` checks both Worker
  bundles against Cloudflare's real limit, `UNCOMPRESSED_LIMIT_KIB` (64 MiB uncompressed on
  every plan, wrangler's `Total Upload`; Cloudflare dropped its compressed-size check on
  2026-09-04, so gzip is for reference only, and a refused upload would come after the D1
  migrations applied), and against `WORKER_BUDGET_KIB` (1600 KiB gzip), our own growth
  ratchet and cold-start proxy, not a platform limit: api = the dry-run
  `apps/server/dist/index.js`, web = `wrangler deploy --dry-run` over the OpenNext output
  with the smoke config plus Alchemy's `minify: true`. Then the Deploy to Cloudflare button's
  dry run (`DIREWORK_DEPLOY_DRY_RUN=1 tsx workers-builds-deploy.ts` over that same bundle) proves
  the root `wrangler.jsonc` parses and both Workers bundle on the button path. After the client JS budget (below), `packages/infra/startup-check.ts`
  bundles both the same way and profiles each with `wrangler check startup` (local workerd,
  no secrets; the api run passes an explicit empty config, `API_STARTUP_CONFIG`, because
  wrangler finds a config by walking up from the entry and the root `wrangler.jsonc`'s remote
  D1 binding can't start locally): Cloudflare refuses a Worker whose global scope takes over 1 s of CPU to start
  (error 10021). It writes the times to the job summary and fails only above
  `STARTUP_FAIL_MS` (500 ms), so runner noise can't fail it. Coverage measures every `src/` file
  (`coverage.include`), not just imported ones — except `packages/db`, which measures only
  its two pure modules (`defaults.ts`, `provision.ts`): the schema files are declarative
  drizzle tables and `index.ts` needs the D1 binding. Every package's thresholds sit about
  five points under the measured values (`bun run test:coverage` in the package prints
  them); raise them when coverage rises, never lower them to go green.
  Right after the Worker budget, `packages/infra/client-budget.ts` holds each route's
  first-load client JS (KiB gzip -9) to its entry in `CLIENT_JS_BUDGETS_KIB`, grouped as token
  pages, public pages and dashboard, each about 3% over the size printed when it was set. It
  reads `apps/web/.next/diagnostics/route-bundle-stats.json`, which Next writes on every
  Turbopack build (undocumented, so a missing or reshaped file fails the step), gzips each
  listed chunk once and sums per route. A route without a budget, or a budget without a route,
  fails too; the table goes to the job summary. A `ZodError` / `drizzle:Name` in the token
  pages' or the landing's chunks fails it as well (`ENFORCE_FORBIDDEN_MARKERS`, on since zod
  and the D1 schema left the browser bundles); the dashboard isn't scanned, since Theme Center
  and Replies validate with the save schemas.
- `.github/workflows/codeql.yml` — CodeQL JavaScript/TypeScript analysis plus a separate
  GitHub Actions (workflow) analysis job, both with the `security-extended` query suite on
  pushes, PRs, and a weekly schedule. Both skip a private repository (code scanning is free
  only on public ones; the Deploy to Cloudflare button can make a private copy), and the
  weekly run is upstream-only (a scheduled event carries no repository).
- `.github/workflows/audit.yml` — daily + manual: `bun run audit:dependencies` against
  the lockfile, so an advisory published between pushes fails a run and notifies the
  owner.
- `.github/workflows/ci.yml` — push to `dev` + PRs (dev/main): calls `verify.yml`, plus a
  `dependency-review` job on PRs (fails on high-severity advisories). GitHub's
  dependency graph reads only literal `package.json` ranges — not `bun.lock` or
  `catalog:` versions — so `bun audit` (in `verify.yml`) is the real lockfile gate.
  Pushes to `main` are deliberately not a trigger: a push there is a merge, which
  `deploy.yml` (and the docs deploy) already verify, so verify runs twice per merge
  instead of three times; `workflow-security.test.ts` pins the trigger.
- `.github/workflows/uptime.yml` — every 30 minutes + manual, and only when the
  repository variables `UPTIME_API_URL` and `UPTIME_WEB_URL` are set: curls api `/ready`
  and web `/api/version` (2 Worker requests per run, 96 a day; up to 6 per run / 288 a day while both keep
  failing and `--retry 2` fires) and keeps ONE
  `uptime`-labelled issue — opened when either fails, commented on while the outage
  lasts, "Recovered" + closed when both answer. `permissions: {}` at the top and only
  `issues: write` on the job; no checkout, no actions, no secrets (the test pins all of
  it). The free fallback for instances without an external monitor
  (deployment/free-plan-limits.mdx → Monitoring).
- `.github/workflows/deploy.yml` — push to main (or manual): a `guard` job refuses any ref
  but `refs/heads/main` (`::error title=Deploy refused::`, before verify spends a runner
  half-hour), then `verify.yml` **including the build** (`needs: guard`), then validates
  required secrets/vars, then Alchemy deploy. The guard's `configured` output gates verify and
  deploy: true upstream (a missing secret there must still fail, in validation), or with a
  `CLOUDFLARE_API_TOKEN` repository secret or the required `BETTER_AUTH_URL` repository
  variable (the guard has no environment, so an environment-only secret is invisible to it);
  otherwise a `::notice title=Deploy skipped::` — a copy made with the Deploy to Cloudflare
  button is deployed by Workers Builds and must not spend half an hour of Actions per push.
  **Deploy runs under Node via the lockfile-pinned local `tsx`
  (`node ./node_modules/.bin/tsx`) — Bun segfaults on the Alchemy program** (same lesson
  as Wolfathon), and `npx -y` would fetch an unpinned tsx at deploy time.
  The deploy job runs in the `production` GitHub environment. Its secrets may be
  environment or repository secrets (an environment secret wins); this instance keeps them
  at repository level by the owner's choice, so don't propose moving them.
  Secrets: `CLOUDFLARE_API_TOKEN`, `ALCHEMY_PASSWORD`, `ALCHEMY_STATE_TOKEN` (**shared
  fleet token** — auths the shared account-wide `alchemy-state` store worker; the shared
  token is what makes sharing safe, a per-app token against it is the "token is invalid"
  clash), `BETTER_AUTH_SECRET`, `PROXY_SECRET` (min 32 chars; signs the forwarded client
  IP — `resolveProxySecret` refuses to invent one outside `--dev`, where it is generated
  per run), `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`. Repository
  **variables**: `BETTER_AUTH_URL`, `CORS_ORIGIN` (required); `DOCS_URL`,
  `PRIVACY_POLICY_URL`, `TERMS_OF_SERVICE_URL` (optional).
  A manual dispatch takes a `force_state_token` input (→ `ALCHEMY_STATE_FORCE_UPDATE`)
  for one-time state-token recovery, and `skip_e2e` (hotfix only → `run-e2e: false`);
  normal push deploys leave both false, so the browser suite always gates a push deploy.
  **`NEXT_PUBLIC_SERVER_URL` is deliberately NOT a deploy variable** — Alchemy injects the
  api worker's resolved URL at build and runtime, so setting it would be dead config.
  The last step is a smoke check (`packages/infra/smoke-check.ts`, logic in `smoke.ts`,
  6×10s polling per probe): api `/ready` must answer 200 with `limits: "ok"` (all four
  rate-limit bindings attached), web `/api/version` must report the deployed commit, web `/`
  must render, redirects not followed (the SSR path, whose session helpers fail closed when
  the api is down): 200 with `DireWork` and `<h1` in the body (claimed), or a redirect to
  same-origin `/setup` that then renders the claim page or answers an Access login
  redirect (unclaimed; any other redirect fails), and
  `GET /rpc/user.me` must refuse an anonymous caller (redirects not followed): 401 through
  the proxy (`ownerProcedure` — the probe that proves the web → api hop; a GET because
  `user.me` is a query), or, when Cloudflare Access fronts `/rpc/*`, a 302/303 to an
  `https://*.cloudflareaccess.com/cdn-cgi/access/login/…` page (`isAccessLoginRedirect`).
  A 200, a 5xx or a redirect anywhere else fails; the success log names which case passed
  for `/` and `/rpc`. Access (account-level, not in this repo) is an extra layer only, never
  a replacement for the owner checks: `/`, `/api/*`, `/bot/*` and `/overlay/*` stay outside
  it, so the api and version probes need no redirect case.
- `.github/workflows/deploy-docs-to-pages.yml` — `verify.yml` with `upload-docs` →
  fumadocs static export → GitHub Pages. Runs only on the upstream repo, so forks
  don't fail on a Pages site they never enabled.
- `.github/workflows/update-license-year.yml` — Jan 1: opens a PR bumping the LICENSE
  year (main is PR-only, so it never pushes to main).

## Deployment

Version/preview URLs are disabled at Nathanial's request. Keep
`previewSubdomains: false` on both Alchemy resources; the production
workers.dev URLs remain enabled because OBS, the bot, and the web proxy use them.
Do not replace Better Auth owner checks with Access or gate the entire public API.

Production: `dirework.mrdemonwolf.workers.dev` (web) + `dirework-api.mrdemonwolf.workers.dev`
(api) + `dirework-db` (D1). Twitch app redirect URLs point at the WEB origin:
`/api/auth/callback/twitch` and `/api/bot/callback/twitch`. Docs:
`apps/fumadocs/content/docs/deployment/` (index.mdx).

**Deploy to Cloudflare button (beta)** — a second, opt-in path for other streamers' instances;
this production instance stays on Alchemy + GitHub Actions. The button clones the repo,
provisions the D1 from the root `wrangler.jsonc` (the api Worker: `dirework-api`, D1, the four
rate limits; no `vars`, so `DEV_LOGIN` can never be a field on the deploy page), prompts only
for the two Twitch keys in `.dev.vars.example`, and runs Workers Builds with the root
`bun run build` (a no-op under `WORKERS_CI`, `packages/infra/root-build.ts`) and `bun run deploy`
(`packages/infra/deploy.ts` routes to `workers-builds-deploy.ts` when `WORKERS_CI=1`, else
Alchemy). That script stops before any change if the web Worker's name belongs to a Worker
without `PROXY_SECRET` (another app). It deploys BOTH Workers from the one build: the web build,
migrations, the api (connected Worker), then the web Worker with `WRANGLER_CI_OVERRIDE_NAME` /
`WRANGLER_CI_MATCH_TAG` stripped (wrangler would otherwise force it onto the api), `--var`s for
the origins it derives from the account's workers.dev subdomain, generated
`BETTER_AUTH_SECRET` / `PROXY_SECRET` through a temp `--secrets-file`, `DEV_LOGIN:false`, then the
same smoke check deploy.yml runs. The api answers `GET /` with a 302 to its web origin, so the
deploy page's "Visit" link lands on the app. Never move an existing instance between the two
paths: Alchemy and wrangler keep incompatible `d1_migrations` ledgers. The root `.env.example`
lives in `packages/infra/` so the deploy page never reads it as six required secrets. What can't
be verified without a live button run is listed on `deployment/one-click.mdx`.

Pinned in `packages/infra` (change deliberately, never via a dependency bump):
- **Compatibility date** — `COMPATIBILITY_DATE` in `deploy-config.ts`, used by both
  workers and by apps/server's dry-run bundle check (a test asserts they match).
  `apps/web/wrangler.jsonc` is generated by Alchemy and gitignored.
- **Alchemy stage** — deploy/destroy use `resolveDeployStage` (`runner` unless
  `ALCHEMY_STAGE` is set), so a local destroy with `CI=true` + `ALCHEMY_STATE_TOKEN`
  finds the CI deploy's state. Local dev keeps Alchemy's per-user stage.
- **Rate-limit namespace ids** are account-wide. Fleet allocation on the shared account:
  linkden production 1000s, linkden non-prod 2000s, **dirework 3001–3004**.
- **Observability** — logs (`invocationLogs: false` — Cloudflare's per-request invocation
  logs persist full URLs, and bot/overlay tokens live in URL paths; the app's own redacted
  console JSON still flows). Automatic traces are disabled on both workers because root
  spans retain full URLs, including bot/overlay bearer tokens and OAuth callback codes.
- **Caching** — OpenNext uses the read-only static-assets incremental cache (prerendered
  routes such as `/robots.txt` render once at build); `apps/web/public/_headers`
  marks hashed `/_next/static/*` immutable.

## Git Workflow

- `main` is production and deploys on push. Branch from it and open a pull request to it.
