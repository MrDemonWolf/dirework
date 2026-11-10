# AGENTS.md

This file provides guidance for coding agents working on the Dirework codebase.

## Critical Documentation Reference

**ALWAYS update this section** when creating or discovering important docs to prevent context loss.

- Historical records (completed plans and reviews) live in `docs/history/`:
  - Node/Postgres → Cloudflare migration (completed) → `docs/history/MIGRATION.md`
  - Pre-migration audit (29 findings, all addressed in the port) → `docs/history/AUDIT-cloudflare-migration.md`
  - Logo generation prompt → `docs/history/logo.md`
- Security policy and production operator checklist → `SECURITY.md`
- Documentation map → `docs/README.md`
- Local synthetic D1 export/restore drill → `packages/e2e/src/recovery-check.ts` (`bun run recovery:check`)
- Production readiness evidence, remaining operator steps, and the Workers CPU baseline (with the GraphQL query to re-measure it) → `docs/production-readiness.md`
- Database schemas → `packages/db/src/schema/` (index.ts, auth.ts, app.ts)
- Setup guides → `packages/infra/.env.example`, docs `apps/fumadocs/content/docs/deployment/` (index.mdx + one-click, github-actions, updating, free-plan-limits)
- Deploy to Cloudflare button (beta, a second path beside Alchemy + Actions) → root `wrangler.jsonc` (the api Worker only; Alchemy never reads it, drift-tested by `packages/infra/__tests__/wrangler-config.test.ts`), `.dev.vars.example` (the two prompts), root `package.json` `cloudflare.bindings`; deploy logic `packages/infra/workers-builds.ts` (pure) + `workers-builds-deploy.ts` (run by `deploy.ts` when `WORKERS_CI=1`; dry-run in verify.yml); docs `deployment/one-click.mdx`
- Container hosting support and platform guide → `apps/fumadocs/content/docs/self-hosting.mdx` (unsupported; no production image)
- Contributor setup + branch/PR workflow → `CONTRIBUTING.md`
- Design system (tokens → generated CSS for app + docs, one spec per component, enforced by `spec-catalog.test.ts`) → `design-system/` (README; color contrast levels per pairing → `design-system/contrast.md`), docs `apps/fumadocs/content/docs/design-system.mdx`; drift check `bun run tokens && git diff --exit-code`
- Which Cloudflare services to use beyond Workers + D1 (KV, Durable Objects, Queues, Cron, …) → `docs/decisions/0001-cloudflare-services.md`
- Rendering and caching (no Cache Components or Partial Prefetching on OpenNext yet, the read-only static-assets incremental cache, which pages the back/forward cache keeps) → `docs/decisions/0002-rendering-and-caching.md`
- Client observability (no Web Vitals or RUM in the app, Web Analytics optional for the docs only, never a beacon on `/overlay/*` or `/bot/*`, client errors by `error.name` only, the capped crash report) → `docs/decisions/0003-client-observability.md`
- PR review checklist (Codex + humans; free-tier cost rules) → `## Code Review Rules` below
- Owner to-dos (Codex auto-review, the optional docs CDN cache) + product backlog → `TODO.md`
- Docs screenshots (capture with `bun run screenshots:capture`, lossless WebP via `cwebp`) → `apps/fumadocs/src/assets/screenshots/README.md`

## Project Overview

Dirework is a Pomodoro timer and task list with Twitch chat integration for co-working
and body-doubling streams. Single-user per instance, one deploy per streamer. Runs
entirely on **Cloudflare Workers + D1** (free plan — no Durable Objects). Streamers login
with Twitch, connect a bot account, configure OBS overlays, and viewers interact via chat
commands.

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

**SSR prefetch + hydration.** `/dashboard`, `/dashboard/styles` and `/dashboard/bot/*` render
with their data: each page loads through `loadAsOwner(start)` (`lib/auth-guard.ts`) — for Bot
settings the shared `bot/(sections)/layout.tsx` does it, ONCE on entering the section, since a
layout is kept across its own pages' navigations and every procedure those pages call is
owner-only. It is ordered by the request's better-auth session cookie (`SESSION_COOKIE_NAMES`,
zod-free `@dirework/api/session-cookie`, the one list both workers import): without one,
`requireSession()` runs first and a cookie-less visitor never spends a batch; with one, the
session check and the batch start together (one api round trip less per owner load), the
session's redirect or error still wins, and a stale cookie may spend one UNAUTHORIZED batch
(`auth-guard.test.ts` pins both orders). The batch is `streamDashboard` / `streamStyles` /
`streamBot` (`lib/server-query.ts`),
which use a per-call `createServerTrpc(queryClient)` (`lib/server-trpc.ts`, no module state)
to issue every query in one tick — `httpBatchStreamLink` folds them into ONE GET straight to
the api worker's `/trpc` (cookie + signed client IP, 5s `INTERNAL_FETCH_TIMEOUT_MS`; never via
`/rpc`) and reads the answer as JSON lines (`trpc-accept: application/jsonl`, which the api's
`@hono/trpc-server` fetch adapter streams natively), so each procedure resolves as soon as the
api writes it. The dehydrated cache goes into a `<HydrationBoundary>`; query keys are path +
input only, so they match the browser `trpc` proxy's. `prefetchQuery` never throws and
`dehydrate` leaves a failed query out (it keeps successes, and in-flight queries as promises:
Progressive sections, below), so a failed prefetch falls back to the client fetch (and its
skeleton).
The client `QueryClient` defaults `staleTime` to `QUERY_FRESH_MS` (30s, `poll-intervals.ts`)
so hydrated data isn't refetched on mount; polls and invalidations ignore staleness, so no
cadence changes. `getServerSession` is wrapped in React `cache()`, so the `(app)` layout
(which passes the session to `Header`/`UserMenu` as a prop — no client `useSession`) and the
page share one get-session fetch, and a request with no session cookie skips that fetch
altogether (`getServerSession` answers null itself: there is no session to look up). A
dashboard hard load costs 2 api requests (get-session + the batch, issued together) and no
web-worker `/rpc` hops before the first poll.
`next.config.ts` sets experimental `staleTimes.dynamic` to the same 30s, so a return to a
visited dynamic section within 30s of its fetch can reuse the server payload; re-check
this experimental Next behavior on each version bump.
**Shell hold (no skeleton on a hard load).** A route's `loading.tsx` is a Suspense boundary,
and on a hard load the `(app)` layout's shell is ready one round trip before the page's
prefetch, so the shell streamed the skeleton and React's SSR reveal throttle then held the
real page back until ~300ms after first paint (20 of 20 Theme Center loads). `lib/shell-hold.ts`
fixes it without an extra request: the page calls `holdShellFor(load())` before any other
await (Next renders a route's layouts and page in parallel, so it registers before the
layout's own await settles), and the `(app)` layout awaits `shellReleased()` (allSettled, a
no-op when nothing is held) after its session, so the page is complete when the shell is
written. A client navigation never runs the `(app)` layout, so its `loading.tsx` skeleton
still shows instantly. `/dashboard` (on `loadDashboard`), `/dashboard/styles` (on
`loadStyles`) and Bot settings (the `(sections)` layout, on `loadBot`: a layout renders in
parallel with the `(app)` layout just like a page) opt in, each loader waiting at most
`SECTIONS_READY_MS` (Progressive sections, below); `shell-hold.test.ts` and
`progressive.test.ts` pin the wiring, and `40-theme-center` / `22-progressive` assert no
painted frame shows a skeleton on a fast load. The hold alone narrows the window but can't
remove the fallback: React still writes it into the shell and reveals the page from hidden
segments further down the same response (first reveal on the next frame, each later one
≥300ms after it), so a browser that paints while still parsing (a slow phone, a CPU-starved
runner: 20 of 20 loads at 6x CPU throttling) showed it for the 300ms throttle. So when the held
work finished (`holdShellFor(load(), everyQuerySettled)`; `shellReleased()` answers whether all
of it did), the `(app)` layout also renders `RENDER_GATE_LINK`, a `<link rel="expect"
blocking="render">` (React hoists it into `<head>`) whose target id is never rendered, so
Chromium holds the first paint until the document is parsed and every reveal lands in one
frame; other browsers ignore it. Never on a page past the deadline: its placeholders must paint
at the deadline (`22-progressive` checks the link is absent there). Not a PPR static shell:
Cache Components and Partial Prefetching stay off while OpenNext can't serve them, and a static
shell would paint its Suspense fallbacks first (`docs/decisions/0002-rendering-and-caching.md`,
pinned by `rendering-and-caching.test.ts`).
**No loading boundary on `/` and `/setup`.** There is deliberately no `loading.tsx` directly
in `app/(app)/` (it would wrap both), so nothing streams until the page's ownership and session
checks answer: a hard load renders complete or answers a real 307 (owner → `/dashboard`,
unclaimed → `/setup`; a claimed `/setup` is a real 404), and a client navigation to them
keeps the previous page until the new one is ready. With one, the skeleton streamed first,
the redirect could only run client-side behind it (an owner's `/` painted that skeleton, then
the dashboard's own) and a visitor's landing waited out the reveal throttle; a shell hold only
narrowed that. The cost is TTFB: `/` answers once both checks are back, then paints once; for a
visitor with no session cookie the session check is free (no get-session fetch), so it waits
on `user.hasOwner` alone — and only until the isolate has seen the instance claimed: `/` uses
`getInstanceOwnedLatched` (`lib/server-session.ts`), a module-scope one-way latch set only by
a real `hasOwner === true` answer (never by the fail-safe `true` on an error or timeout), after
which a cookie-less `/` costs the api nothing. Claimed is monotone (only a manual D1 reset
undoes it), so this is the one allowed module flag; `/setup` keeps the fresh
`getInstanceOwned`, so after a reset the claim page is at `/setup` while `/` may show the
landing until the isolate recycles or the next deploy. `shell-hold.test.ts` pins the missing
boundary and every dashboard route's own; `15-landing` asserts the finished `<main>` in the
first HTML response, a latched landing costing the api zero requests, no painted skeleton
frame (with `user.hasOwner` slowed through the e2e api's `/__e2e/delay`: on localhost it
answers within a frame of the session) and the owner's 307; `00-first-run` the unclaimed 307, the claimed 404 and the owner's 307 from `/setup`.
**Progressive sections** (`/dashboard`, Bot settings, Theme Center; any page can opt in). `streamQueries(start)` starts the
page's batch and waits for it only until every query settles or `SECTIONS_READY_MS` (800ms,
`lib/progressive.ts`) passes, then dehydrates successes as data and the queries still in
flight as pending promises, which stream to the browser inside the RSC payload. The page holds
the `(app)` shell for exactly that (`holdShellFor(load())`, above), so a fast load paints
complete in one go and never renders a placeholder. Each data-backed part of the page is a
`<ProgressiveSection queryKeys fallback>` (`components/progressive-section.tsx`): a Suspense
boundary whose gate (`sectionWait`) suspends only on its own still-streaming queries, so a
query slower than the deadline shows just its section's placeholder (`SectionPlaceholder`,
`data-placeholder="<name>"`, shaped exactly like the live section) and fills in on its own,
from the same request. Static chrome (headings, the greeting) lives outside the boundaries or
is repeated in the fallback. Why a server deadline and not a CSS-delayed placeholder: React
reveals streamed boundaries in batches, the first at once and each later one ≥300ms after the
previous, so a frame painted first and filled a moment later still flashed its placeholders
(2 hard loads in 8 in testing). Why 800ms: a partial paint never finishes sooner (its
placeholders stay ≥300ms), and a production batch (session read + each procedure's D1 reads,
~45ms a round trip from the edge, more on a cold isolate) regularly took longer than the old
150ms, so most real loads painted every section as a placeholder. Keep state two places share inside one section (the
dashboard's checklist and its header Setup button, both gated on `user.me`) so it is never
decided from a pending query; no entrance animation on sections (a fade would replay per
reveal). Known exception: the setup checklist has no placeholder (its presence depends on
`user.me` and a per-browser choice), so a `user.me` slower than the deadline mid-setup pushes the
page down once. To opt a page in: build its prefetch on `streamQueries`, hold the shell on
the loader, and wrap each data section. Bot settings wraps each card in
`BotSection needs={["config" | "user"]}` (`(sections)/bot-data.tsx`): a `ProgressiveSection`
over just the queries that card reads, plus the failed-load retry (`botSectionStatus`,
`lib/bot-section.ts`), with placeholders from `bot-settings-skeleton.tsx`; second known
exception: the Overview's card order depends on `user.me`, so its placeholder takes the
connected arrangement. The Theme Center is ONE section around the whole page (every part of
it reads `config.get`): `StylesSection` (`dashboard/styles/styles-section.tsx`), with
`StylesSkeleton` as its placeholder (`data-placeholder="styles"`). It used to await the whole
`config.get`, so a slow api held its shell for up to the 5s fetch timeout. e2e
`22-progressive` slows one procedure through the e2e api worker's `e2e-delay` cookie
(`packages/e2e/src/api-entry.ts`).

**Per-request factories, no module singletons** (Workers isolate per request):
`createDb()` (packages/db), `createAuth()` (packages/auth), `createContext({ context })`
(packages/api). Never add module-level db/auth/EventEmitter state.

**Real-time = polling.** Overlays poll public tRPC procedures every 5s — POST mutations,
not queries, so the overlay token stays in the request body and out of URLs and logs —
and compute the countdown locally from `targetEndTime`. There is no SSE, no event bus. (The
countdown is local, so the poll only catches state changes; the interval is kept
high to stay within the Cloudflare free-tier request budget.) Every cadence lives in
`apps/web/src/lib/poll-intervals.ts`, each with its request count. Dashboard queries stop
when the tab is hidden and use `dashboardPollInterval`, which slows to 15s after 2 minutes
without input — an authenticated dashboard request is billed twice (web worker → `/rpc`
proxy → api worker), so an untouched dashboard must not out-spend the overlays. On a return
after `QUERY_FRESH_MS` hidden, every stale dashboard query, `timer.get` included, refetches in
the same tick, so the return costs ONE `/rpc` batch (never opt one query out of the focus
refetch: it would follow on its next tick as a second request). The
dashboard's OBS live preview is the overlay page itself in an iframe, so it stops with the
tab the same way: its src carries `?preview=1` (`overlayPreviewSrc` / `isOverlayPreview`,
`lib/overlay-view.ts`), and the overlay pages turn background polling off for it, while an
OBS source (the plain URL) keeps polling in the background. The footer's
new-deploy check (`VersionBadge` → `lib/version-check.ts`, React-free, fake-timer tested)
runs only in the signed-in owner's tab (the `(app)` layout passes `checkForUpdates` from its
session; viewers on `/` and `/setup` get a static badge) and only while that tab is visible:
one static `/version.json` revalidation per `VERSION_CHECK_MS` (5 min, ≤12/hour, 0 Worker
requests). A return to the tab checks only once that much has passed since the last check,
and checking stops once the tab is stale (the Reload chip shows).
**Token pages reload once after a deploy** (`lib/deploy-reload.ts`, React-free, unit-tested):
an overlay or bot page stays open across deploys, so it could keep running code the api no
longer matches. The api worker stamps its `BUILD_ID` binding (the deploy's short git sha,
`resolveBuildId` in `packages/infra/deploy-config.ts`, the same command as
`NEXT_PUBLIC_COMMIT_SHA`) on every response as `x-dirework-build` (`buildIdHeader`,
`apps/server/src/lib/build-id.ts`; CORS exposes it; `@dirework/api/build-id`), and
`publicTrpc`'s fetch (`utils/public-trpc.ts`) hands each answer to `deployReloader().noteResponse` — no request of its
own. While that id differs from the page's own build, the page asks `/version.json` (static,
0 Worker requests) at most once per `DEPLOY_CONFIRM_MIN_MS` (1 min) whether the web worker
serves it yet (Alchemy deploys the api first and builds the web after it, so an earlier
reload would only fetch the old page), then reloads once when its caller says it is safe:
the timer overlay off a running countdown (`isTimerCountingDown`), the task overlay any time
(`useReloadAfterDeploy` on each poll's `dataUpdatedAt`), the bot page after getSession or a
heartbeat while `session.idle()` (no ingest, dock click, pending ban cleanup or queued reply)
— its pagehide release hands the lease to the reloaded page. sessionStorage
(`dirework.reloaded-for-build`) records the build it reloaded for, so a page never loops;
blocked storage, a "dev" build or no header (local dev, e2e: `BUILD_ID: ""`) turns it off.
Cost per open page per deploy: one web HTML request, plus release + getSession + heartbeat on
the bot page.
**A lapsed sign-in stops the dashboard** (`lib/auth-lapse.ts`): when an `/rpc` call comes
back UNAUTHORIZED or FORBIDDEN (signed out in another tab, a revoked session), or an edge
sign-in wall such as Cloudflare Access answers with a redirect (the `/rpc` fetch,
`fetchRpc`, uses `redirect: "manual"`, so it surfaces as an opaque redirect →
`AuthLapsedError` instead of a cross-origin CORS failure that read as "can't reach the
API"), `authLapseLink` (the `/rpc` client's first link) marks the page lapsed BEFORE React
Query handles the failure: React Query re-reads every observer's `refetchInterval` while
recording the error, ahead of the cache's `onError`, so marking there would let one more
poll out per query. From then on `dashboardPollInterval` returns `false`, reads are answered
locally (no request), writes still go out (a draft can be saved after signing in elsewhere),
and ONE persistent sonner toast (`AUTH_LAPSED_TOAST_ID`, "Your sign-in expired", Reload)
replaces the per-poll error toasts; the QueryCache and MutationCache handlers raise it. The
lapse lasts until the reload, which passes the edge wall and `requireSession` again. The
browser's default query `retry` is `shouldRetryQuery`: never a 4xx (`data.httpStatus`, or the
response status of a non-tRPC answer such as the rate limiter's 429), two retries for a
network failure or 5xx; the server's QueryClient keeps `retry: false` (setting a default
would make `prefetchQuery` retry). A refused poll used to go out 4 times a cycle, forever
(≈2,500 Worker requests an hour per signed-out tab); now it is one request.

**Twitch bot = browser page.** `/bot/<token>` (token-gated, `instanceConfig.botToken`)
holds the IRC WebSocket (`wss://irc-ws.chat.twitch.tv`) via `apps/web/src/lib/irc-client.ts`,
relays chat to `bot.ingest` (stateless, runs command logic against D1), and
sends back the returned replies. Only lines whose first word is a Dirework command or an
alias are relayed (`isDireworkCommandLine` in the zod-free `@dirework/api/chat-commands`,
which also owns `KNOWN_ALIAS_TARGETS` / `META_COMMANDS` / `normalizeAliasToken` and is
the parser `handleMessage` uses); `bot.getSession` returns the alias keys and `commands`
(every built-in name, `BUILTIN_COMMAND_NAMES`), so new aliases, and built-ins a later
deploy added, reach an open page at the hourly revalidation or on reload. The page relays
a first word that is compiled in, in `commands` or an alias (an older api without the
field leaves the compiled-in set; the list never removes one). **Shared Chat:** a PRIVMSG or
CLEARCHAT whose `source-room-id` tag differs from `room-id` is a partner channel's line
copied into ours (its own `id`, the source channel's badges) and is dropped in
`irc-client.ts` (`isFromSharedChatPartner`), so partner viewers can't add tasks, partner
mods can't moderate, and partner bans can't wipe tasks here. **Replies:** twitch.tv
prefixes a Reply-button message with `@<parent login> `; when `reply-parent-msg-id` is set,
`stripReplyMention` drops that one mention so `@bot !done` relays as `!done` (in a reply to a
reply the prefix is the thread root's, so `reply-thread-parent-*` is tried first). The relayed
text is clamped to `MAX_RELAYED_MESSAGE_LENGTH` (600, in `@dirework/api/chat-text`; the
`bot.ingest` schema's `.max` reads the same constant) with `truncateToLength`, which counts
UTF-16 units and never splits a surrogate pair. zod's string `.max()` counts code points,
never more than units, so the clamped relay always parses. Disabled commands are still
relayed (the server drops them), so an enable toggle applies instantly. `META_COMMANDS`
(`dw`, `dwhelp`, `dwcommands`) are always on (no enable switch) but still muted/blocked and
claimed like any command. `!dw` is the viewer help namespace (`packages/api/src/bot/viewer-help.ts`):
`!dw` / `!dw help` → the built-in starter guide (not editable, so it survives a reworded
`!help`; a tasks-off line when task commands are disabled), `!dw help <command>` (name,
`!name`, any case, or an alias via `resolveAlias`) → one fixed plain-language line,
`!dw commands` → the `!dwcommands` reply. Answered from the bot_config row ingest already
loaded: no extra D1 read or write. The default `msg_help` holds the same `STARTER_STEPS`
(a test pins it), and every built-in line is byte-tested under `MAX_CHAT_BYTES`. `MODERATION_COMMANDS`
(`mute`/`unmute`/`block`/`unblock`, also in `chat-commands`) are built-in names (relayed, never
aliasable) but NOT alias targets; they are mod-only. `handleMessage` gates every line on the
`bot_config` row ingest already loads, BEFORE any claim: a blocked login (unless broadcaster)
and anything but a mod's `!unmute` while muted return silently, so they cost no write.
**Who can add tasks** (`bot_config.task_access`: `everyone` default / `followers` /
`subscribers` / `vips`; `TASK_ACCESS_LEVELS` in `@dirework/db/defaults`, logic in the zod-free
`@dirework/api/bot-permissions`) gates only `!task` and `!next` (`mayAddTasks` in
`bot/commands.ts`, after the usage check). Each level admits the ones above it; broadcaster and
mods always pass. `isVip` / `isSubscriber` come from IRC tags/badges (`vip` tag, `subscriber`
tag, `subscriber/` or `founder/` badge) and are trusted like `isMod`: the bot token is the
gate. Only `followers` costs anything, and only for a viewer the badges don't admit: one
primary-key read of `follower_check` (`services/follower-check.ts`; 7-day TTL for a follow,
10 minutes for "not following"), and on a miss ONE Helix Get Channel Followers call as the bot
(`services/twitch-helix.ts` `lookupFollow`, scope `moderator:read:followers`, bot must be a
mod), whose clean answer is upserted in a batch that also prunes rows past 7 days through
`follower_check_checked_at_idx`. Fails closed: no scope, no account, 401/429/5xx or a timeout
→ `followCheckFailed` reply, nothing cached. **Ban cleanup:** the bot page ignores a timeout
(CLEARCHAT with `ban-duration`); a ban (`parseClearChat` → `permanent`) schedules ONE
`bot.ingest` `clearchat` per login `BAN_CLEANUP_DELAY_MS` (5 min) later. The viewer chatting
again in that window (proof of an unban) or a timeout for them (a ban turned into a timeout)
cancels it, and `dispose` clears the timers (closing the page inside the window skips the
cleanup). The server just removes the tasks and returns `banCleanup: { removed }`. No Helix
ban lookup: Get Banned Users answers only the broadcaster's own token, so a separate bot
account could never use it, and the scope is not requested.
`bot.ingest` returns `{ replies, muted }` (the post-command mute state, so the page's "Muted"
status follows `!mute` without a request) and `bot.getSession` carries `muted` from its single
bot_config read. Bot lives only while that page is open. Two views of ONE session
(`parseBotView` in `lib/bot-view.ts`): the default is the **blank widget** — a transparent
page that paints nothing (the `(bot)` layout forces `html,body` transparent like the
overlays; the dock and the notices paint their own background), so it can sit on any OBS
browser source or Moblin browser widget scene; its state goes only to `document.title`
(`botPageTitle`: "DireWork bot · Connected" / "· Muted" / "· Action needed") and an sr-only
live region, and even the terminal phases (`revoked`, `reauth`, `invalid`) and the `(bot)`
error boundary stay off the stream (sr-only `role="alert"`; the dock and Dashboard → Bot
show them). `?view=dock` is the visible control panel for an OBS custom browser dock or a
pinned tab (`bot-dock.tsx`, inside `bot-dock-view.tsx` with the terminal notice, which
`bot-console.tsx` loads through `next/dynamic` (SSR on) only for the dock, so the widget never
downloads the dock UI; a centered `max-w-md` column on the OBS grey: LED, mute state,
last error, recent commands, Reconnect, command buttons; the title bar plus Mute/Unmute and
Reconnect are a `sticky top-0` strip, so a ~400×200 or 240-wide dock never scrolls them away) over the SAME session — no poll;
Reconnect re-creates the session (one `getSession`, like a reload). The dock wears OBS Studio's Yami dark palette (`color.obs` tokens → `*-obs-*`
classes) in every app theme; `muted` and `red` are lifted off Yami so every dock text pair clears AA
(`obs-contrast.test.ts`). Its command buttons (`lib/bot-dock-commands.ts`: Start/Pause/
Resume/Skip/Reset, Mute/Unmute, Clear done; Reset and Clear done confirm) add NO server
surface: `session.runCommand(line)` sends the chat line (`!timer pause`, `!mute`,
`!clear done`) through the same serialized `bot.ingest` as the channel broadcaster —
`username` = channel login, `twitchId` = `getSession`'s `broadcasterId` (the owner's Twitch
id, which `deriveChatPrivileges` turns into broadcaster/mod rights; `isMod` is not claimed),
and a fresh `crypto.randomUUID()` `messageId` per click for the `processed_chat_message`
claim. Replies are shown in the dock, never `client.say`'d. One request per click (a busy
guard disables every button while one is in flight); while muted only Unmute is enabled; with
no `broadcasterId` (an older api worker) the buttons stay off. A closed OBS dock destroys the page (stops the
bot); a tabbed one keeps running. The setup checklist's bot step and Bot settings' "Run the bot"
card hand the URL out through ONE component, `components/bot-page-handoff.tsx`: a "How will
you run the bot?" segmented radiogroup (Base UI `radio-group` on the shared segmented recipe; "Widget" / "Dock / browser
tab", copy and steps in the pure `lib/bot-run-modes.ts`), then a single `SecretUrlRow` for the
chosen view under a visible "Widget URL" / "Dock URL" label (keyed on the view, so a switch
never reads as a reset), and that view's steps — never two look-alike masked rows. The pick is
per-browser localStorage (`dirework.bot-view`, default widget on SSR/hydration), through
`lib/use-stored-choice.ts` like the checklist's "Finish later". The card adds
Reset (one token: "Reset both bot page URLs?") and "Open widget" / "Open dock".
**One bot page at a time (chat lease).** Only one open bot page (widget or dock) joins chat:
after `getSession` succeeds the session claims the lease with `bot.heartbeat({ token,
instanceId })` BEFORE connecting IRC (`instanceId` = `pageLeaseId()` in
`lib/bot-lease-release.ts`: one `crypto.randomUUID()` per page load, minted on first use in a
module variable and read only from the console's session effect, never in render or on the
server; every session the page starts shares it, so the dock's Reconnect and the `(bot)` error
boundary's auto-restart, which remounts the console, renew the lease instead of standing by
for it), then checks in every `BOT_HEARTBEAT_MS` (2 min,
`poll-intervals.ts`). The lease is `instance_config.bot_lease_instance_id` /
`bot_lease_seen_at` (`0021_bot_page_lease`), written only by `services/bot-lease.ts`: ONE
guarded UPDATE by primary key that takes/renews it when free, expired (`BOT_LEASE_TTL_MS` =
5 min, `@dirework/api/bot-lease`, zod-free) or already ours, or unconditionally with
`takeover`; a standby page's check-in is answered from the token read with no UPDATE.
`holder: false` → phase `standby` (IRC disconnected, no hourly revalidation, heartbeat keeps
checking and takes over once the lease expires; dock: "The bot is running somewhere else" +
**Take over** → `takeOver()` = getSession + forced heartbeat; widget: title "DireWork bot ·
Standby"). `bot.ingest` takes `instanceId` and refuses a page whose lease another page holds
(CONFLICT + `BOT_STANDBY_MESSAGE` → `classifyBotError` "standby" → immediate standby), from
the `requireBotInstance` read it already does; no `instanceId` (a page loaded before the
lease) still relays. A failed claim fails OPEN (an api blip or an older api worker must not
keep the only page off chat). On `pagehide` the holder sends `bot.release` as a plain
`keepalive` fetch (`lib/bot-lease-release.ts`; sendBeacon can't send JSON), so a reload or
the next page takes the chat at once. `user.me` returns `botPageSeenMsAgo` (an age, not a
timestamp) from the instance row it already reads; the dashboard's header chip
(`dashboardBotChip`, `lib/bot-status.ts`) says "Bot connected" when the last answer had it
under the TTL, "Bot offline" when not, "Bot not connected" without an account — never from
the local clock (a running page renews without telling the dashboard). When the lease in
the last answer would run out, `scheduleBotPresenceCheck` (`lib/bot-presence.ts`, fake-timer
tested) refetches `user.me` ONCE (visible tab only; at most once per lease window) and
re-arms from the fresh answer: ~1 `user.me` refetch (2 Worker requests via `/rpc`) per
5 min while a bot runs and the dashboard is visible, nothing while none runs or the tab is
hidden. Resetting the bot URL (`rotateInstanceToken("botToken")`) clears the lease in the
same UPDATE. e2e: `/__e2e/bot-lease` DELETE frees the lease (`clearBotLease`).
Chat token comes from `bot.getSession` (server refreshes it; the
refresh token and client secret never reach the browser). Each PRIVMSG's IRC `id` tag is
forwarded as `messageId` and, once it resolves to an enabled Dirework command, claimed in
`processed_chat_message` (pruned after 5 minutes via the `processed_at` index), so a second open bot page is a no-op
and other bots' `!` commands cost no writes. A 60s liveness watchdog sends its own PING
and reconnects if a full tick passes with no inbound line; a `msg_duplicate` NOTICE
re-sends the line once with an invisible suffix, and chat-mode/ban/timeout NOTICE msg-ids
surface as actionable errors. Outbound replies are throttled
by a rolling token bucket (`apps/web/src/lib/rate-limiter.ts`: 20 msgs/30s + ≥1s gap,
bounded queue) — never a fixed spacer. The page revalidates the chat token hourly
(`REVALIDATE_INTERVAL_MS`; `getSession({ revalidate: true })` → Twitch `/oauth2/validate`)
and bounds the auth-failure recovery loop. Both tRPC clients time-box every request at 30s
(`lib/fetch-timeout.ts`, tRPC's signal combined via `AbortSignal.any` with a fallback),
so a hung `bot.ingest` rejects and the serial ingest queue moves on. The session state machine lives in `apps/web/src/lib/bot-session.ts`
(`createBotSession`, React-free so it is tested with fake timers); errors are classified by
`lib/bot-session-errors.ts`. UNAUTHORIZED = the bot link was reset (`revoked`);
PRECONDITION_FAILED carrying `BOT_REAUTH_REQUIRED_MESSAGE` (shared constant in the zod-free
`bot-lease.ts`, thrown by `twitch-auth.ts`) = the bot's Twitch login can't be refreshed
(`reauth` screen); NOT_FOUND (no bot account or owner) = a `not-configured` phase that polls
every 60s (`NOT_CONFIGURED_POLL_MS`; its "checking every minute" line is `notConfiguredMessage`,
built from it); anything else (incl. SERVICE_UNAVAILABLE from a Twitch 429/5xx) is transient and
backs off exponentially (5s up to 5min, with jitter). The two steady cadences
(`REVALIDATE_INTERVAL_MS`, `NOT_CONFIGURED_POLL_MS`) live in `poll-intervals.ts` with their
request counts; `bot-session.ts` re-exports them for its tests, and keeps the backoff (failure
retries, not a cadence).

**Command aliases** are stored **canonically without a leading `!`** (`{ t: "task" }`).
`normalizeAliases` / `normalizeAliasToken` + `KNOWN_ALIAS_TARGETS` (all in the zod-free
`packages/api/src/chat-commands.ts`, re-exported by `config-shared`) are the single source shared by the chat resolver
(`resolveAlias`), the `commandAliasesInput` schema, and the dashboard editor — they accept
either form and reject empty, too-long (over `ALIAS_MAX_LENGTH`), multi-word,
built-in-shadowing, duplicate, recursive, and unknown-target entries (each issue carries its input index so the editor flags the row). (Fixes the old `!!task`
bug where the UI stored `!t → !task` and the resolver re-prefixed `!`.)

**API request logging** uses a structured, redacted middleware
(`apps/server/src/lib/logger.ts`), NOT `hono/logger`: it logs only
`{ id, method, path, status, ms }` with the query string stripped, so OAuth codes/state
and tokens can never reach logs. It stamps an `x-request-id` response header AND puts the
id on the Hono context (`getRequestId(c)`) — downstream middleware needs it before a
response exists, so reading `c.res` there is too late.

**Telemetry** (`apps/server/src/lib/telemetry.ts`) emits one JSON line per event, which is
how Workers observability ingests it. `recordMetric` takes a name from a CLOSED union and
a label matching a safe-token regex; `recordError` logs the error's *name* only — never
its message or stack, because a D1 error echoes SQL (and task text), and a fetch error
echoes the URL (and OAuth codes). Wired at: the rate limiter (429s), the tRPC `onError`
hook (procedure failures — tRPC errors never reach `app.onError`), the bot OAuth
token-exchange and account-upsert paths, and the readiness probe. Bot reconnects happen in
the browser and are deliberately NOT reported back (it would burn free-tier requests).
Apart from the crash report below, the browser reports nothing: no Web Vitals or RUM, never
a beacon on `/overlay/*` or `/bot/*` (their paths are bearer tokens), and a client error only
ever by `error.name`.
**Crash report** (`docs/decisions/0003-client-observability.md`): the `(overlay)` and `(bot)`
error boundaries each hold ONE module-scope reporter (`createCrashReporter`,
`apps/web/src/lib/crash-report.ts`) that sends `publicTrpc.crash.report` direct to the api at
the first crash and then at most once per `CRASH_REPORT_INTERVAL_MS` (10 min) per page —
a crashed page doesn't poll, so nothing else would carry it. The input is strict: the page's
own token, a surface from the closed `CRASH_SURFACES` (`overlay_timer`, `overlay_tasks`,
`bot_widget`, `bot_dock`; zod-free `@dirework/api/crash-report`) and `error.name` held to
`CRASH_NAME_PATTERN` (telemetry's safe-token class, short enough that `<surface>:<name>`
stays a whole label; the client sends "Error" for anything else). The procedure checks the
surface's token (one primary-key read), logs one `client.crash` metric through the
`recordClientCrash` hook `createContext` takes from the api worker (packages/api never
imports telemetry), writes nothing, and always answers null. `crash.*` falls in the
`RL_TOKEN` bucket, so a crash loop never spends the overlay or bot bucket. Cost: 0 requests
while healthy; ≤144 Worker requests and ≤144 D1 primary-key reads a day per stuck page.
The dashboard's `(app)/error.tsx` reports nothing (the owner is looking at it).

**`/health` is liveness, `/ready` is readiness.** `/health` has no dependencies, so a D1
outage can't make the worker look dead; `/ready` pings D1 and returns 503 when it can't.
`/ready` also reports `limits`: `ok`, or `missing:RL_AUTH,…` naming the rate-limit bindings
that did not attach (`missingRateLimitBindings` in `apps/server/src/lib/rate-limit.ts` — a
property check on the env, never a `limit()` call). The status stays 200 either way: the
limiter fails open by design and readiness must not flap, so the post-deploy smoke check is
what requires `ok`. Local `bun run dev` attaches none of them (alchemy 0.94's miniflare mapping
drops `namespace_id`, which miniflare requires), so dev reports `missing:…` and isn't rate
limited; it also encrypts local Alchemy state with a fixed password when `ALCHEMY_PASSWORD` is
unset (`resolveAlchemyPassword` in `packages/infra/deploy-config.ts`, #225).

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

## Commands

```bash
bun run dev           # Alchemy dev: api worker :3000 + web :3001 + local D1 (migrations applied) + docs :4000
bun run dev:web       # Web app only (standalone Next dev :3001; API comes from `bun run dev` or a deployed origin)
bun run build         # Build all apps
bun run check-types   # TypeScript type checking across all packages
bun run test          # Vitest unit tests across all packages
bun run e2e           # Playwright browser tests (build the web worker first; see Testing)
bun run db:generate   # Generate a Drizzle migration from schema changes
bun run deploy        # Alchemy deploy (both workers + D1) — CI does this on main
bun run destroy       # Tear down the Cloudflare deployment
```

Local env lives in `packages/infra/.env` (+ mirrored `apps/server/.env`,
`apps/web/.env`); see `packages/infra/.env.example`.

`config-shared` builds zod schemas as it loads, so browser-bundled web code takes its values
from the zod- and schema-free modules (`config-shared` re-exports the ones server code reads
from it): defaults and `TRPC_MAX_BATCH_SIZE` from `@dirework/api/config-defaults`, chat byte
helpers and `MAX_MESSAGE_TEMPLATE_BYTES` from `@dirework/api/chat-text`, command names and
the alias normalizer from `@dirework/api/chat-commands`, the bot page's fixed error messages
from `@dirework/api/bot-lease`, the bot OAuth error copy from `@dirework/api/bot-permissions`,
field limits from `@dirework/api/style-limits`, and the crash report's surfaces and name
pattern from `@dirework/api/crash-report`. Types still come from `config-shared`.
Only the Theme Center and Replies pages load zod and `config-shared`, to check a save against
the server's own input schemas (`updateStylesInput` / `updateBotSettingsInput`; Theme Center
length fields also use `cssLengthSchema`). Nothing the web app loads may reach the D1 schema
(`@dirework/db/schema`, drizzle-orm, cuid2): `config-shared` reads only the import-free
`@dirework/db/defaults` at runtime (where `SINGLETON_ID` lives). The import walk in
`apps/web/src/lib/__tests__/browser-imports.test.ts` follows every static value import from
each route entry (pages, layouts, boundaries, the client providers) and fails with the chain
when one breaks either rule; its `ZOD_PAGES` lists the two exceptions.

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

### tRPC / API layer

Routers in `packages/api/src/routers/` (`user`, `task`, `timer`, `config`, `overlay`, `bot`, `stats`, `crash`).
Three tiers: `publicProcedure` (overlays + bot page, token-gated),
`protectedProcedure` (valid session), and **`ownerProcedure`** (session AND
`user.isOwner`, fails closed with FORBIDDEN). Every dashboard/config/task/timer/
token/bot-account procedure uses `ownerProcedure` — being signed in is not
authorization. Only genuinely public, token-gated procedures stay
`publicProcedure`.

**Setup checklist flags ride on `user.me`:** `me` selects the three `setup*Confirmed`
columns from the `instance_config` row it already reads and returns
`setup: { botSource, timerOverlay, tasksOverlay }` (no extra statement).
`user.confirmSetupStep` (`ownerProcedure`; `confirmSetupStepInput` = `step` enum +
`confirmed`, strict) is one `updateSingleton` UPDATE of exactly that column per click and
returns the fresh `setup`, so the dashboard can patch `me` in place instead of refetching.
Detection is explicit owner confirmation: a flag must never be set from an overlay poll
or `bot.ingest`, which would be a write on a poll path.
Owner actions that kill a confirmed URL clear its flag in the write they already do:
`rotateInstanceToken` (overlay or bot URL reset) un-confirms that step in the same UPDATE,
and `disconnectBotAccount` resets `setupBotSourceConfirmed` in the batch that deletes the
account (`user.disconnectBot` returns the fresh `setup`).
The dashboard renders it as the **"Set up streaming" checklist**
(`components/setup-checklist.tsx`; steps, copy and progress math in the pure
`lib/setup-steps.ts`): step 1 (bot account) is the only *detected* step (`me.botAccount`);
steps 2–4 are the owner's "I added it to OBS" / "Mark as not added" clicks — explicit
confirmation, never detection. A click patches only `setup` on the current `user.me`
entry with a functional `setQueryData` (optimistic; rollback restores just that flag, never a
snapshot), never cancels an in-flight `user.me` fetch (an overlay reset's refetch carries
the rotated token), and refetches once only if such a fetch overlapped or the write failed
(`shouldRefreshMeAfterConfirm`); the checklist never polls, and the bot page URL
(`bot.getIngestInfo`) loads only while step 2 is open (step 2 is `BotPageHandoff`). Step handoffs reuse `SecretUrlRow`
without its Reset action (omit `onRegenerate`). "Finish later" is per-browser localStorage
(`dirework.setup-collapsed`); the header band's Setup button reopens the card.

**Done-task retention + bounded list reads.** Task polls (overlay every 5s, dashboard)
must never scan the task table — D1's free tier caps rows read at 5M/day.
`listTasks` / `listOverlayTasks` read open tasks plus the newest `DONE_TASK_LIST_LIMIT`
(50) done tasks via `task_status_completed_idx` (status, completed_at), merge them into
list order in JS, and return `{ tasks, counts: { open, done, doneByAuthor } }` — `counts.done` /
`counts.doneByAuthor` are index COUNTs of ALL done rows (overall and per author), so
`{done}/{total}` headers, including each author group's, must use `counts`, never the
array length. The overlay skips done rows entirely (count only) when `showDone` is off.
The open slice is capped too: **`MAX_OPEN_TASKS` (200, `@dirework/api/config-defaults`)**
open (pending/started/active) tasks for the whole instance. Every task-creating path
checks it INSIDE its guarded INSERT … SELECT (`hasRoomForOpenTaskSql`, an index COUNT on
`task_status_completed_idx`), so concurrent creates can't pass it: `createTask` (dashboard
`task.create` → PRECONDITION_FAILED `TASK_LIST_FULL_MESSAGE`; chat `!task` / `!next` → the
`noTaskAdded` reply, nothing written), `replaceActiveTask` (allowed AT the cap since the swap
never grows the list; its complete-old UPDATE requires the replacement row, so a refused
`!next` leaves the focus active and returns `full: true` — `isTaskListFull` is read only on
that failure path) and `restoreTask` (open snapshots only; `task.restore` tells a full list
from a double-clicked undo with one read on the null path). `listTasks` /
`listOverlayTasks` read the open slice with `LIMIT MAX_OPEN_TASKS`. The per-viewer chat cap
`CHAT_OPEN_TASK_CAP` (20) still applies underneath.
`purgeExpiredDoneTasks` (indexed DELETE of done rows with `completed_at` older than
`DONE_TASK_RETENTION_MS` = 24h, best-effort, never throws) runs on writes only:
`createTask`, `markTaskDone`, `replaceActiveTask`, `startTimer`, `resetTimer` — never on a
poll. A test asserts via EXPLAIN QUERY PLAN that none of these queries full-scans.

**Dashboard stats** (`services/stats-service.ts`, pure calendar math in `stats-days.ts`):
`daily_stat` holds one row per owner-local day (`"YYYY-MM-DD"` in
`instance_config.time_zone`, UTC when null). It is written ONLY as a side effect of writes
that already happen, as `INSERT … ON CONFLICT(day) DO UPDATE SET x = x + excluded.x`:
`maybeAdvanceOverdueTimer` credits the work phases `catchUpOverdue` walked past (full length +
1 pomodoro each, on the day each phase ENDED), and `skipTimerWithResult` / `resetTimer` (now a
guarded CAS after a catch-up) credit `workedMs` (length minus remaining, so paused time never
counts; never a pomodoro). All three go through `casTimerWithCredits`: the guarded CAS and
`focusCreditStmts` (INSERT … SELECT … `WHERE changes() > 0`) in ONE batch, so credits land only
when the CAS wins (two pollers can't double count) and atomically with it (a reader that sees
the advanced timer sees them); a poll with nothing overdue reads/writes nothing extra (the zone
is read beside `timer_config`, only once a timer is overdue). **Chat paths pass the zone**:
`requireBotInstance` selects `time_zone` with the token gate and `MessageContext.timeZone`
flows into `markTaskDone` / `replaceActiveTask` / the timer actions (`TimerStatsOpts`), so a
chat line adds no instance_config read (`bot-ingest.test.ts` pins it). Task completions (`completeTask`,
`completeActiveTask`, `replaceActiveTask`) put `countTaskDoneStmt` in the SAME `db.batch`
right after the guarded done UPDATE; it counts only if `changes() > 0` and the row carries
that UPDATE's exact `completed_at`, so a repeat "done" or `task.restore` never counts twice.
`tasks_done_chat` = author is not the owner, decided in SQL (owner twitch_id, Twitch account
id or user id). Recording is best-effort and never fails the write it rides on: if a combined
batch throws (D1 batches are atomic, so nothing applied), `casTimerWithCredits` and the task
paths (`withStatsFallback`) retry the same guarded mutation alone; the zone read and the prune
swallow their errors (`stats-service.sqlite.test.ts` breaks `daily_stat` with triggers to pin it).
`pruneDailyStats` (PK range DELETE, > `STATS_RETENTION_DAYS` = 400) runs in `startTimer`.
`stats.summary` (ownerProcedure) reads ≤35 rows by PK range (this week + 4 before it) and
returns today, this week (`focusDays`), a week streak (`capped` when it reaches the window
start, shown "5+") and 14 daily buckets, after advancing an overdue timer first (so a
dashboard opened after an unattended session counts it, though `timer.get` races in the same
batch); it rides `streamDashboard`'s one batch and is never polled — the dashboard's
`useStatsRefresh` (`lib/stats-refresh.ts`: a QueryCache subscription to the timer and task-list
queries only, not an observer; it stores its watermark before invalidating, so one change is
one refetch) invalidates it when the timer
query sees another phase, from a poll or a timer action's answer written into the cache
(`timerPhaseKey`: status, cycle, total and phase end, so work → work of
the next cycle counts) or `task.list` shows a newer completion (`latestCompletion`: the
newest `completedAt`, monotonic, unlike `counts.done`, which the purge can hold level), plus
once just after each local midnight (`scheduleDayRollover`, one timer a day). `user.setTimeZone` (guarded UPDATE, `is not`) is sent once by `useTimeZoneSync` when
`me.timeZone` differs from the browser's zone. UI: `components/dashboard-stats.tsx`
(`StatTiles` strip under the greeting, `FocusChart` inline SVG under the timer digits).

**Task mutations are atomic.** `activateTask` / `markTaskDone` run their
multi-step work in ONE `db.batch` (atomic on D1), `promoteNextPending` is a
single guarded UPDATE with a subquery, and a **partial unique index**
(`task_one_active_per_author_idx`) makes "≤1 active task per Twitch user" a DB
invariant. `createTask` catches the resulting UNIQUE violation and falls back to
`pending` rather than dropping the chat message.
**Focus + started.** Per author: ≤1 focus (`status='active'`, the index above) plus ≤
`MAX_STARTED_PER_AUTHOR` (2, `@dirework/api/config-defaults`) parked `started` tasks;
`status` is plain text, so `started` needed no migration. `OPEN_STATUSES` includes it (open
counts, `CHAT_OPEN_TASK_CAP`, list reads). Every cap check runs INSIDE the guarded UPDATE
(`startedCountSql` subquery), never read-then-write: `startTask` (pending → focus when the
author has none, else `started` under the cap, else `cap_reached`), `pauseTask` (started →
pending; focus → pending + promote, never the paused row), `activateTask` (old focus →
`started` if room, not counting the target, else `pending`), `restoreTask` (a `started`
snapshot → focus if none, `started` under the cap, else `pending`). Promotion
(`promoteNextPendingStmt`, used by done/remove/pause) takes the oldest started task by
(order, id), then the first pending. List order (`sortTasksForList`): (priority, order, id),
then each author's rows re-ranked focus → started → rest within the slots that author
already holds, so author groups keep their order. `task.start` / `task.pause` back the
dashboard's Start / Pause (see Dashboard). **Chat:** `!start N` (own task only, like `!done N`; pending → focus or started, the
`startTask` outcome picks the reply; a full hand — focus + 2 started — is answered from the
open list already read, no write), bare `!pause` = the focus (like bare `!done`), `!pause N`
= that focus/started task (`pauseTask`), and `!check` / `!check @user` append the built-in
`(+n more started)` via `withCheckSuffix` (template filled to fit beside it;
`getViewerInProgressTasks` / `findInProgressTasksByUsername`, which replaced
`getActiveTask` / `findActiveTaskByUsername` there: one read of only the ≤3 in-progress rows
through the partial indexes `task_in_progress_author_idx` (author_twitch_id, status) and
`task_in_progress_username_lower_idx` (lower(author_username)), both `WHERE status in
('active', 'started')` from `0023_in_progress_task_idx`; the query repeats that WHERE as a
literal (`IN_PROGRESS_STATUS`), since SQLite won't match a partial index against bound params).
`!start` / `!pause` hand the row they already loaded to `startTask` / `pauseTask` (no
re-read; the cap-vs-stale check is a SELECT inside `startTask`'s batch).
Replies `taskStarted` / `taskStartedFocus` / `startCapReached` / `noTaskToStart` /
`taskPaused` / `noTaskToPause` are `bot_config` columns from `0022_start_pause_replies`
whose frozen column default IS the current wording (`NEW_COLUMN_WORDING` in config.test.ts),
with placeholders `{count}` / `{max}` (`MAX_IN_PROGRESS` = 1 + `MAX_STARTED_PER_AUTHOR`). Chat positions (`getViewerOpenTasks`, `!done 2`, `!today`) still number by (order, id). Bot ingest is serialized
client-side (a serial queue in `createBotSession`, `apps/web/src/lib/bot-session.ts`) so chat commands apply in
order. List ordering tiebreaks on `id` so concurrent creates sort deterministically.
Dashboard removal is one click with an Undo toast: `task.restore` → `restoreTask`
re-inserts the removed row (same id, author, placement, timestamps) in ONE INSERT … SELECT;
a removed `active` task comes back `pending` if removal promoted another, so the
single-active index holds. Owner action, so no per-viewer caps apply (`MAX_OPEN_TASKS` does).

**Services own mutations** (`packages/api/src/services/`): `task-service`, `timer-service`,
`overlay-service`, `bot-moderation`, `stats-service`, `twitch-auth`, `tokens`, `singleton`, `provision`. Both tRPC routers and
`bot.ingest` call the same service functions — never duplicate mutation logic in a router
or command handler (audit M1). Pure logic (timer-logic.ts, config-shared.ts, services)
must not import `@dirework/env/server` — Vitest runs in Node and cannot resolve
`cloudflare:workers`.

**Validation is centralized** in `config-shared.ts`: `cssColorSchema`,
`cssLengthSchema`, `fontFamilySchema`, `opacitySchema`, `chatMessageSchema`.
The CSS ones are **allowlists, not length caps** — style values are interpolated
into overlay CSS, so `;`/`{}`/`url()` must never survive validation. Chat
messages are bounded by **UTF-8 bytes** (`truncateToBytes`, `MAX_CHAT_BYTES`),
never characters — an IRC line caps at 512 bytes, so 500 emoji would overflow it; a reply
template may also repeat one placeholder at most `MAX_PLACEHOLDER_REPEATS` (4) times
(`chat-text`). **Every limit is one zod-free constant** read by both the save schema and the
editor (min/max, arrow stepping, inline error, counter from 80%):
`@dirework/api/style-limits` holds `TIMER_/TASK_LENGTH_LIMITS` (per style path: a px range,
optional `%` / `vw`·`vh` ranges, up to 4 shorthand values; rem/em = 16px, never negative;
`boundedLengthSchema` + `lengthIssue`), `TIMER_/TASK_NUMBER_LIMITS` (ring width/gap 0–40,
lines, scroll), the bullet/tick `OVERLAY_ICONS` (lucide ids stored in the old
`*_char` columns; `overlayIconSchema`), and the phase label caps
(`PHASE_LABEL_MAX_GRAPHEMES` 16 via `Intl.Segmenter`, `PHASE_LABEL_MAX_BYTES` 48;
`phaseLabelSchema`); `ALIAS_MAX_LENGTH` (25, no "!") and `MAX_COMMAND_ALIASES` (50) live in
`chat-commands`; the dashboard timer fields' ranges are `TIMER_FIELD_LIMITS` in `config-defaults`
(tighter than `updateTimerConfigInput`, which stays the authority; a test holds each bound
inside it). A stored value
outside a newer limit is **never migrated, it is clamped on read** in the build* helpers
(`clampTimerStyles` / `clampTaskStyles`: nearest bound, or the default when the unit is no
longer accepted; `toOverlayIcon` maps old glyphs; `clampPhaseLabel`; `limitPlaceholderRepeats`;
aliases re-run through `normalizeAliases`), so a whole-group save of what was read always
passes (`clamp-on-read.test.ts`), and every preset sits inside every limit
(`theme-presets.test.ts`).

**Abuse protections:** Cloudflare rate-limit bindings (`RL_AUTH`, `RL_BOT`,
`RL_TOKEN`, `RL_OVERLAY` — separate buckets so a flood on one can't starve
overlay polling) applied in `apps/server/src/lib/rate-limit.ts`. The limiter key
(`clientKey`) is, in order: `session:<sha256>` for a better-auth session cookie whose
HMAC signature verifies offline under `BETTER_AUTH_SECRET` (`lib/session-cookie.ts` —
the limiter runs before better-auth, so an unverified cookie must never mint its own
bucket); `ip:<forwarded>` when the web proxy's `PROXY_SECRET` signature verifies; else
`ip:<CF-Connecting-IP>` (X-Forwarded-For is never trusted). `selectBucket` charges a
batched `/trpc/a,b` request to the STRICTEST bucket among its procedures (auth 20 < token
60 < overlay 120 < bot 300 per minute), matched on procedure-name prefixes after
percent-decoding, never a substring of the path. The bot page throttles each viewer
before relaying (`lib/viewer-throttle.ts`: > `VIEWER_COMMAND_LIMIT` = 6 commands per
30s rolling window are dropped with no request, logged once per burst; never the
broadcaster or mods; ≤ 500 viewers tracked). Viewer text is sanitized by the zod-free
`sanitizeDisplayText` (`@dirework/api/chat-text`: bidi overrides/isolates and zero-width
characters dropped — ZWJ kept inside emoji sequences and ZWJ/ZWNJ between letters —
control characters to spaces, then `limitCombiningMarks`) on every write of task text
(`taskTextInput`, `chatTaskText`, task-service), phase labels (`phaseLabelSchema`) and
display names (`chatDisplayName`: sanitized, ≤ `MAX_DISPLAY_NAME_LENGTH` = 25, login
fallback), and again by the overlay at render. `taskRestoreInput` holds authors to chat's
limits (id `[A-Za-z0-9]` ≤ 32, login ≤ 25, display name ≤ 25) and `task.restore` accepts a
non-Twitch id or login only when it is the owner's own (`isRestorableAuthor`). The CSS
allowlists cap length with `{ abort: true }`, so the pattern never sees an oversized
string. A global
`bodyLimit`; streamed (not buffered) proxy bodies with a 413 pre-check in
`auth-proxy.ts`; and `AbortSignal.timeout` on every outbound Twitch fetch. The
limiter **fails open** if a binding is absent — it's a brake, not a dependency.

Token gates: `verifyOverlayToken` / `verifyBotToken` (constant-time compare, bounded
zod inputs). Resetting the bot URL (`bot.regenerateBotToken`) also kills the chat token the
old page was handed: `revokePreviousChatToken` refreshes through the lease, then revokes the
previous access token at Twitch (revoking an access token does not kill the refresh token),
best-effort inside `REVOKE_BUDGET_MS` (shared with `disconnectBotAccount`, under the
`/rpc` proxy's 15s); the URL always rotates first, and `chatToken`
(`revoked`/`unconfirmed`/`no-account`) drives fixed dashboard copy. Never return `accessToken`/`refreshToken` from any procedure (audit H1).

### Database

Schema split: `auth.ts` (Better Auth tables), `app.ts` (instanceConfig, botAccount, task,
timerState, timerConfig, timerStyle, taskStyle, botConfig,
processedChatMessage, dailyStat, followerCheck), `index.ts` (relations). `instanceConfig` holds the three tokens,
the cached `channelLogin`, the owner's IANA `timeZone` (nullable, `0020_daily_stats`; see
Dashboard stats), and the dashboard setup checklist flags
`setupBotSourceConfirmed` / `setupTimerOverlayConfirmed` / `setupTasksOverlayConfirmed`
(`integer({mode:"boolean"})`, NOT NULL default false; added expand-only by
`0018_setup_confirmations`), which only `user.confirmSetupStep` writes, and the bot page
lease `botLeaseInstanceId` / `botLeaseSeenAt` (nullable, `0021_bot_page_lease`), which only
`services/bot-lease.ts` writes. `botConfig.muted`
(boolean) and `botConfig.blockedViewers` (JSON array of lowercase logins, ≤
`MAX_BLOCKED_VIEWERS` = 200; added expand-only by `0019_bot_mute_blocklist`) are written only
by `services/bot-moderation.ts` (shared by the chat commands and `config.setBotMuted` /
`blockViewer` / `unblockViewer`) as guarded JSON1 UPDATEs — `json_insert` under `NOT EXISTS
(… json_each …)` plus the cap, `json_group_array` filter under `EXISTS` — never a
read-modify-write; blocking deletes the viewer's tasks in the same `db.batch`.
SQLite idioms: booleans `integer({mode:"boolean"})`, timestamps `integer({mode:"timestamp_ms"})`
with `unixepoch('subsecond')*1000` defaults, JSON columns `text({mode:"json"}).$type<T>()`
(commandAliases, scopes), opacities `real`, cuid2 ids. Config rows are singletons
(`SINGLETON_ID`, defined in the import-free `packages/db/src/defaults.ts` and re-exported by
the schema), lazily provisioned; all columns have defaults. The bot_config `msg_*`
column defaults are **frozen** (`*_MESSAGE_COLUMN_DEFAULTS` in `packages/db/src/defaults.ts`):
the wording the app uses is `DEFAULT_*_MESSAGES`, and `buildBotConfig` reads any stored value
that equals a frozen or legacy default (`LEGACY_*_MESSAGES`) back as the current default, so
rewording a reply needs no migration — append the old wording to the legacy list instead. `botAccount` carries a
nullable `refreshLockedUntil` lease that serializes concurrent Twitch OAuth refreshes
(Twitch invalidates the old refresh token on rotation, so the refresh spends the token as
of the lease and persists conditionally on it). Only the holder clears its lease (every
release, including the successful token write, matches the lease value — a holder whose
lease expired still saves the tokens Twitch rotated but leaves the newer lease alone, and
a caller whose spent token Twitch rejects returns tokens another caller published instead
of surfacing reauth); a waiter that sees the lease released with tokens
unchanged retries once as holder to surface the real failure; a bot reconnect resets the
lease to null. The API maps flat DB
columns ↔ nested config objects via build/flatten helpers in
`packages/api/src/config-shared.ts`.

Migrations: `bun run db:generate` → SQL in `packages/db/src/migrations` → applied by
Alchemy (dev and deploy). Never edit applied migrations. Migrations are
**expand/contract**: they apply before the new workers go live and the old web worker
keeps serving during the deploy, so a migration only adds (tables, nullable/defaulted
columns, indexes); drop or rename a column — or drop an index — one release after no deployed code reads
it (e.g. `0017_drop_task_status_idx` contracted 0015's superseded `task_status_idx`).

### Authentication

- Better Auth on the api worker; browser reaches it through the web origin proxy.
  `baseURL` = web origin. Cookies sameSite lax/secure/httpOnly. First user to sign in
  claims the instance (`isOwner`); config singletons provisioned on session create.
  A later sign-in by anyone else is refused with the `instance_claimed` error code, which
  better-auth appends to the `errorCallbackURL` (`signInWithTwitch` in
  `lib/auth-client.ts` passes the bare page; `lib/sign-in-errors.ts` maps the code to copy,
  as it does the bot OAuth `/?error=not_authenticated|not_owner` redirects;
  `instance_claimed` also carries a `cta` linking to the deploy guide).
  `/` (`app/(app)/page.tsx`) sends the owner to `/dashboard` and an unclaimed instance to
  `/setup` (real 307s: no loading boundary wraps `/` or `/setup`, see "No loading boundary on
  `/` and `/setup`"), so only non-owners ever see it: it renders `viewer-landing.tsx`, a static
  server component (no queries, no polling; `viewer-landing.test.ts` pins it and the e2e
  spec `15-landing` asserts zero `/rpc` requests) built from `BRAND`, `DEMO_SESSION`
  (`components/stream-scene.tsx`) and the shared command rows (`lib/command-rows.ts`, also
  the Bot settings reference). The page reads `?error=` from `searchParams` and passes the
  resolved copy to the `sign-in-notice.tsx` island, which only strips the query via
  `history.replaceState`; `owner-sign-in.tsx` holds the one "Sign in with Twitch" button
  (the header's signed-out button hides on `/` and `/setup`). Docs links come from the web
  worker's `DOCS_URL` binding (`lib/landing-links.ts`). `/setup` (unclaimed only; a real 404
  once claimed) is built
  the same way: a static server component (`setup/setup-content.tsx`, pinned by
  `setup-page.test.ts`) with the `claim-button.tsx` island ("Claim with Twitch", error
  callback `/setup`), the same `?error=` notice, and `<StreamScene compact>` (overlays, no
  chat). Its headings are single text nodes because `00-first-run` greps the raw HTML.
  **Signed-out pages stay light:** every sign-in / sign-out handler (`owner-sign-in.tsx`,
  `claim-button.tsx`, the header's Sign in, the account menu's Sign out) loads the auth client
  on the click through `lib/load-auth-client.ts` (a failed chunk load after a deploy calls
  `location.reload()`), never a static import; and the signed-in dropdown
  (`components/account-menu.tsx`: Docs, Report a problem, a separator, a NEUTRAL Sign out) is
  a `next/dynamic` (SSR on) component `UserMenu` renders only with a session, so `/` and
  `/setup` never ship Base UI Menu or floating-ui. `account-menu.test.ts` pins both. The
  header logo links the owner to `/dashboard` (everyone else to `/`).
  "Claimed" = the `user` table has ANY row (`hasOwner`); there is no in-app ownership
  transfer — recovery from a squatted first deploy is the D1 reset documented in
  deployment/index.mdx ("Recovering an instance someone else claimed").
- Owner sign-in requests only the `openid` scope; the required email is a
  `<twitch sub>@users.twitch.invalid` placeholder (`twitchPlaceholderEmail`). Account
  linking is disabled (sign-in matches on the Twitch account row). The owner's own
  Twitch OAuth tokens are never stored (account create/update hooks null them) and
  sessions keep no IP or user agent; expired sessions, and expired `verification` rows
  (abandoned OAuth state; `purgeExpiredVerifications`, best-effort, a range on
  `verification_expires_at_idx` from `0024_verification_expires_idx`), are purged at
  sign-in. Migration
  `0014_scrub_owner_pii` scrubs rows written by earlier builds, but migrations apply before cutover, so a sign-in served
  by the old worker could write tokens back. The token scrub is therefore re-run after
  cutover on every deploy (`packages/infra/post-deploy.ts`, called from `alchemy.run.ts`)
  and at every sign-in (`scrubOwnerTokens`). `DISABLED_AUTH_PATHS`
  404s every better-auth route Dirework doesn't use; it only matches exact paths, so
  parameterized ones (`/reset-password/:token`) go in `DISABLED_AUTH_PATH_PREFIXES`,
  404ed by a small `onRequest` plugin. From better-auth 1.7.11 the Twitch id_token is
  signature-verified against Twitch's JWKS (`https://id.twitch.tv/oauth2/keys`, one
  extra fetch per sign-in); `create-auth.test.ts` signs test tokens RS256 and stubs it.
- Bot account connection = separate OAuth flow on Hono: `/api/bot/authorize` →
  `/api/bot/callback/twitch` (state cookie, `BOT_SCOPES` in `@dirework/api/bot-permissions`
  = `chat:read chat:edit user:read:chat user:write:chat moderator:read:followers` — the
  browser bot speaks IRC, which needs the `chat:*` pair; the `user:*` Helix pair is unused
  but kept to avoid a future reconnect; `moderator:read:followers` is the Followers task
  access check. A bot connected before it keeps working: `user.me` returns
  `botAccount.missingScopes` (derived from the stored scopes, which are never returned), and
  Bot settings prompts one reconnect only when the level is Followers.
  `user:bot` is deliberately NOT requested until a server-side (EventSub) bot exists:
  Twitch asks apps to request only the scopes current features use;
  only Twitch's `access_denied` is a cancel — any other Twitch `error` is
  `authorization_failed`; error reasons surfaced as `?bot=error&reason=…` toasts — the dashboard maps the code to
  fixed copy via `botOAuthErrorMessage` and never renders the raw query param).
- Server components check sessions via `lib/server-session.ts` (`getServerSession()` —
  forwards cookies to the api worker; null without a fetch when the request carries no
  better-auth session cookie). Never import `@dirework/auth` or `@dirework/db`
  in apps/web. It returns only `ServerSession` = `{ user: { name, image, isOwner } }`,
  built field by field (`toServerSession`, `isOwner` only from a JSON `true`), never
  better-auth's get-session body: pages pass the session to client components (`Header`,
  `UserMenu`, `Dashboard`), whose props are serialized into the RSC payload, and that body
  carries the raw `session.token` the HttpOnly cookie keeps from scripts, the session id and
  the placeholder email. A field the UI needs is added to `ServerSession` by name;
  `server-session.test.ts` fails if a token, id, IP, user agent or email gets through.

### Overlay System

Public routes `/overlay/t/[token]` (timer) and `/overlay/l/[token]` (tasks), transparent
for OBS. Poll `publicTrpc.overlay.getTimerState` / `getTaskList` (POST mutations, token
in the body) every 5s with the shared `OVERLAY_POLL_QUERY_OPTS` (`poll-intervals.ts`:
`refetchIntervalInBackground: true`, `meta: { silent: true }` so a failed poll never toasts
onto the stream), then `refetchIntervalInBackground: !preview`: the dashboard's live
preview loads the page with `?preview=1`, so it skips its polls while the dashboard tab is
hidden (one focus refetch on return once the payload is past `QUERY_FRESH_MS`); OBS loads
the plain URL and is unchanged. Timer display re-renders locally once per
displayed second from `targetEndTime` (a `setTimeout` chain aligned to the countdown's own
second boundary via `msUntilNextSecond`), and the ring uses a matching 1s linear
`stroke-dashoffset` transition. React Query keeps the last payload on failed refetches so
OBS sources don't blank, and the `(overlay)` error boundary renders nothing and re-mounts
after 10s. So does the root `global-error.tsx` (a crash above the route groups) on an overlay
or the bot widget: it inlines the root layout's `THEME_INIT_SCRIPT` to mark the surface before
paint (re-marked by `isTransparentSurface` on a client render), paints a transparent canvas
with the notice sr-only, and resets after 10s; elsewhere it is the dark crash page with its
own `<title>`. Two ring shapes: circle + rounded-rect squircle. The timer is drawn at a
fixed pixel size (`config.dimensions`) wrapped in `<AutoScale>` (`components/auto-scale.tsx`),
which uses a ResizeObserver to scale it up/down to fill the OBS browser source while
preserving aspect ratio. Inside the frame, `useTimerTextFit` (`lib/use-timer-text-fit.ts`)
fits the label, countdown and cycle lines to the ring's inner edge: each line first renders
at its configured size (deterministic first render), a `useLayoutEffect` reads each box once
via `offsetWidth`/`offsetHeight` (layout px, so AutoScale's transform doesn't skew it), and
the pure `fitTimerLines` / `fitShape` (`lib/timer-fit.ts`: circle chord at the line's height,
squircle inner width narrowing in the corner bands, the panel with the ring off or too small
to draw — `ringFitsFrame`, the same rule `ProgressRing` skips by) returns
per-line scales ≤ 1 that commit before paint. Lines never wrap; below `MIN_FIT_SCALE` (0.5)
a line is cut with an ellipsis (a frame too short for the stack even at that floor lets it
overflow vertically rather than shrink to nothing). A mount measures once: the fit seeds
the frame size it measured, and `observeFrameSize`'s synchronous first report (that same
box) is skipped. It re-fits only when an input changes (the clock's length, not each tick),
a web font finishes loading after the fit measured (`watchFontLoads`: every `loadingdone`,
and `fonts.ready` only if a font was still loading at the fit), or the frame's layout size
or the viewport changes (`observeFrameSize`: one ResizeObserver on the frame plus a window
`resize` listener, so `vw`/`%` dimensions and `vw`/`vh` font sizes refit when the OBS source
resizes) — no per-frame or per-tick work.
While idle the overlay renders a full preview (configured work
length + full ring) instead of blanking, so streamers can position it during setup.
Before the first payload lands, and whenever the server answers null (invalid or reset
token), both overlays render nothing (`lib/overlay-view.ts`), so a stale OBS URL goes
blank instead of showing a fake 00:00 timer or empty list. A truncated URL (`/overlay/t`,
no token) matches no route and gets the root 404 (`app/not-found.tsx`) without the
`(overlay)` layout; `lib/theme-init.ts` still marks it `data-surface="overlay"`, the
`index.css` base rules keep its canvas and body transparent, and the page hides itself with
the `on-overlay:` custom variant, so it composites as nothing too (`theme-flash` pins it).
Recommended OBS source sizes (the dashboard's size chips): 300×300 timer, 700×800 tasks.
**Task overlay text** has no length cap beyond `MAX_TASK_LEN`: it wraps
(`overflow-wrap: anywhere`, so URLs and no-space strings break instead of being cut
mid-letter), `dir="auto"` on the text and author name, and ends in an ellipsis after
`display.numberOfLines` (default 4, range `TASK_LINES_MIN`–`TASK_LINES_MAX` = 1–6 in
`@dirework/api/config-defaults`; the save schema takes only that range, and
`clampTaskLines` holds rows saved under the old 1–100 range to 6 on read in
`nestTaskStyleRow` and again at render). Zalgo: `limitCombiningMarks`
(`@dirework/api/chat-text`, zod-free) keeps ≤ `MAX_COMBINING_MARKS` (2) combining marks
per base character; task-service (`createTask`, `replaceActiveTask`, `editTask`, text and
display name), the chat commands (`chatTaskText`, so replies echo what is stored) and
`bot.ingest`'s display name apply it on the way in, and `TaskListDisplay` again at render
for older rows. With scrolling off, `StaticList` shows whole rows only (`fitStaticList` in
`lib/overlay-view.ts`): a row that doesn't fit and every row after it are hidden, a group
with no row showing is hidden header and all, and a group cut part way is clipped at its
last shown row; it hides with `visibility` / `clip-path` written straight to the DOM (no
layout change, so no ResizeObserver loop), reads every box before it writes any (a read
after the writes forces another style recalc), and measures after each render (a poll that
brought new data) and on resize, never per tick. Each author's rows arrive focus → started
→ rest (server order); the focus (`active`) row gets the username-color tint and an
"Active" label, a parked `started` row only a "Started" label (no tint), both chosen by
`taskStatusLabel` (`@dirework/overlay-kit`, re-exported by `lib/overlay-view.ts`) and drawn by ONE label element in
`config.task.usernameColor` at `max(ACTIVE_LABEL_MIN_PX = 14px, 0.55 × task font)`;
`theme-contrast.test.ts` holds Active on its tint and Started on the bare group to AA for
every preset. `DEMO_SESSION` carries one started task, so the Theme Center preview, the
landing `StreamScene` and the docs mocks show the label.

**Style defaults upgrade on read** (same idea as the bot replies): the timer_style/task_style
column defaults are frozen (`TIMER_STYLE_COLUMN_DEFAULTS` / `TASK_STYLE_COLUMN_DEFAULTS` in
`packages/db/src/defaults.ts`); the look a fresh instance gets is `DEFAULT_TIMER_STYLES` /
`DEFAULT_TASK_STYLES` (same file, re-exported by `@dirework/api/config-defaults`; the
"Default" preset IS these objects). `buildTimerStylesConfig` / `buildTaskStylesConfig` run
`upgradeLegacyStyleRow` first: per style group (`ring`, `fontSizes`, `header`, `task`…), when
EVERY column still holds the frozen default or a `LEGACY_*_STYLE_VALUES` entry, the group
reads back as the current default. Group-level, not per column, so a saved preset that
repeats one old default (Minimal Light's 1px borders) reads back exactly as saved — a test
round-trips every preset. Trade-off: a whole group hand-set to exactly the old defaults reads
as "never customized". To change a default, edit `DEFAULT_*_STYLES` and append the replaced
value to `LEGACY_*_STYLE_VALUES`; no migration. The active task row is a static username-color
tint plus an "Active" label (no glow); renderer constants (`TIMER_CYCLE_OPACITY`,
`MORE_FOOTER_OPACITY`, `TASK_ROW_GAP_PX`) live in `lib/overlay-view.ts`; `ACTIVE_ROW_TINT_PERCENT`
lives in `@dirework/overlay-kit` and is re-exported there. They are contrast-tested per preset (`theme-contrast.test.ts`, every
translucent layer composited over a black AND a white stream): task text, header, timer digits
and the "Started" label at AAA (7:1), username, "Active", counters and done text at AA.
Overlay font faces are self-hosted (`public/fonts/fonts.css`, generated by
`scripts/fetch-fonts.ts`) and loaded only by the `(overlay)` layout and the Theme Center page;
the dashboard's own faces come from `lib/fonts.ts` (body/mono, on `<body>`, not preloaded) and
`lib/heading-font.ts` (Montserrat, preloaded, published on `<body>` by the `(app)` layout only,
via `headingFontBodyCss` — on body, not a wrapper, so portaled dialogs and menus inherit it; the
root, `(bot)` and `(overlay)` layouts never import it, so an overlay or bot console never fetches
it). `font-scope.test.ts` pins all of it. Those UI faces (and the docs site's, in
`apps/fumadocs/src/app/layout.tsx`) are `next/font/local` over the self-hosted woff2 files in
`packages/fonts/files` (Montserrat 400–800 variable, Plex Sans 400–700 variable, Plex Mono
400/500/600), so builds make NO network calls — `next/font/google` downloads at build time and
failed CI whenever the runner couldn't reach Google (`Can't resolve
'@vercel/turbopack-next/internal/font/google/font'`). `scripts/fetch-fonts.ts` (`UI_FACES`) is
the only thing that talks to Google Fonts, run by hand; `packages/fonts`' test forbids
`next/font/google` in either app and checks every `src` path resolves to a committed file.

**Token pages load no toast host and no presets.** The OBS overlays and the bot page show
no toasts and no Theme Center. The one sonner `Toaster` is `components/app-toaster.tsx`,
mounted only by the `(app)` layout. `utils/query-client.ts`'s QueryCache and MutationCache hand a
failure to whatever `lib/query-error-reporter.ts` holds, which `app-toaster.tsx` sets to
`toastQueryError` / `toastMutationAuthLapse` as its module loads (never lazily: "Can't reach the DireWork API" must
show when the network is down), so a token page registers none and loads no sonner.
`lib/overlay-view.ts` takes its fallback styles from `lib/config-types`, never
`lib/theme-presets` (the preset table, plus `lib/utils`' tailwind-merge and clsx through its
`isDeepEqual`). `browser-imports.test.ts` ("what the token pages load") walks the static
imports of both overlays and the bot page, the root layout included, and pins it.
**Providers only where they're used.** The root layout mounts no client providers (only the
static theme-init `<head>` script). The `(app)` layout mounts `components/providers.tsx`
(next-themes through the store bridge, React Query, devtools), the `(overlay)` layout only
`OverlayQueryProvider` (React Query; overlays never read the theme), and the `(bot)` layout
none: the bot page calls the plain `publicTrpc` (`utils/public-trpc.ts`), never React Query.
The shared QueryClient lives in `utils/query-client.ts`, the dashboard's `/rpc` options proxy
in `utils/trpc.ts` (which no token page imports). `browser-imports.test.ts` ("providers only
where they're used") pins it: no next-themes on a token page, no React Query on the bot page,
no options proxy or devtools on an overlay.

### Theme Center & Frontend

Design language: a conventional **neutral dark UI** (GitHub/Vercel/Linear style), dark-first
with a coherent light mode; the console grammar (panels, mono labels, LED chips) stays.
Montserrat (display, tabular-nums timer digits), IBM Plex Sans (body), IBM Plex Mono
(labels/tokens/status). Near-black zinc surfaces with no color cast (background
`#0c0c0e`, cards `#151518`, muted text `#b3b3bc` dark / `#4f4f57` light), one standard blue accent:
`--primary` (`#236fea` dark / `#105fd9` light) is the FILL behind white labels, and
`--link` (`#6bb0ff` dark / `#004abb` light) is the TEXT form (links, icons, active nav);
focus rings use `--ring`. Use `text-link`, never `text-primary`: no blue works both under
white text and as text on near-black. Contrast: body, muted and link text are AAA (7:1) on
every plain surface in both themes, as are the dark status tones; white on the blue and
Twitch fills, red and the light status tones are AA (4.5:1, chips ≥ 5:1); input borders,
the focus ring, switch tracks, chart bars and status dots are ≥ 3:1. Every pairing and its
level is in `design-system/contrast.md`, asserted by `tokens-contrast.test.ts`. Cornflower is the secondary; Twitch purple is
reserved for the Twitch sign-in/connect buttons; amber = paused, emerald = live/connected
(LED-style chips). **One selected look:** every segmented control (the tab lists, the Theme
Center's Timer / Tasks preview toggle, the bot page handoff's Widget / Dock radios) is built
on `segmentedTrack` / `segmentedItem` from `components/ui/tabs.tsx` — a neutral `bg-muted`
track, and the selected segment in the blue accent in BOTH themes (`border-primary` edge,
`primary/10` wash, `link` label; no `dark:` override), keyed on `data-active` /
`aria-pressed` / `data-checked`. Not a solid `--primary` fill: the amber unsaved dot sits on
the selected tab and is 1.03:1 on light `--primary`. A pending edit is always `UnsavedDot`
(same file; `TabsTrigger`'s `dirty` renders it). `menu-consistency.test.ts` pins both, and
e2e `40-theme-center` / `27-bot-page-handoff` compare the computed looks.
Palette lives in `design-system/tokens.json`; OBS overlay presets are
separate and keep their own colors. All animation respects `prefers-reduced-motion`;
inputs ≥16px on touch (iOS zoom). Destructive actions (token regenerate, disconnect,
clear, stop) always confirm via the AlertDialog primitive. Editors with dirty state use
the unsaved-changes guard hook. 6 theme presets in `lib/theme-presets.ts`.
**Dashboard** (`/dashboard`, `dashboard.tsx`): both panels open with a one-line header
(`PANEL_HEADER_CLASS` in `lib/panel-header.ts`: the `h2` and its live state, no eyebrow or
subtitle) — "Timer" with `TimerPhaseChip`, "Tasks" with "N open / N done" and the options
menu. The timer console is then a `lg:grid-cols-5` panel — `TimerInstrument` (digits, phase
rail, cycle dots; hollow dots preview the planned run while idle) in 3/5, and in 2/5
`TimerTransport` (`[Start] [Skip] | [Stop]`; Skip/Stop exist only mid-run) with "Now: <focus>
· also: <started…>" under it (the owner's own focus and started tasks, `ownerInProgress` in
`lib/task-utils.ts`, read from the cached `task.list` by an observer with no
`refetchInterval`, so no new request; the "also" part truncates at half the line; nothing
when the owner has no focus), `TimerSettings` behind the "Edit session settings" `SectionGroup`
(its collapsed summary is `formatSessionSummary` in `lib/session-summary.ts`, from the SAVED
config with `TIMER_CONFIG_DEFAULTS` fallbacks) and `ObsSources` (`components/obs-sources.tsx`):
both overlay URLs in one block, a "Timer" / "Tasks" tab each (URL row with Show/Copy/Reset,
the 300×300 / 700×800 size chip, a "Live preview" toggle whose iframe only exists while on
and loads the overlay with `?preview=1`, so it stops polling while the tab is hidden;
only the selected tab is mounted). The tab and the preview switch live in the console
(`useObsPreview`): below `lg` the preview is inline under the URL row; from `lg` it opens as
the console's third column (`ObsPreviewColumn`: overlay name + "Close live preview") and
`.timer-console-grid` (index.css) slides instrument | controls from 3/5 · 2/5 over to make
room. One iframe at most either way. A transport click is ONE `/rpc` request: `timer.start` /
`pause` / `resume` / `skip` / `reset` answer with the timer row as it stands after the write
(`timer.get`'s type, checked at compile time), and `applyTimerResult` (`lib/timer-cache.ts`)
cancels any `timer.get` still in flight, then writes that answer into the cache, never a
re-read; a null answer (nothing changed, so the console was stale) re-reads once. `onSuccess`
returns that promise, so the button stays pending until the console shows the new phase.
**Config saves merge, never re-read.** Every `config.*` write answers with what it stored
(`updateTimerConfig` the timer config, `updateStyles` both style sets plus the timer config,
`updateBotSettings` the bot config row, `setBotMuted` `{ muted }`), and `applyConfigResult`
(`lib/config-cache.ts`, the one home for it) cancels any `config.get` still in flight, then
merges the answer with that procedure's merge (`timerConfigSaved`, `stylesSaved`,
`botSettingsSaved`, `botMutedSaved`); with nothing cached it reads once instead. So a save is
ONE `/rpc` request. `botSettingsSaved` takes only the fields the save sent, so a live switch's
answer can't put back a mute or block that reached the cache after it left. The instant
settings (mute, the Task/Timer switches, "Who can add tasks") share `useInstantSetting`
(`lib/use-instant-setting.ts`): the value asked for while pending (`instantValue`), and both
toasts from the mutation's own callbacks, so leaving the page mid-save keeps the toast (a
per-call `mutate(…, { onSuccess })` is dropped on unmount). Block / unblock
answer with the login only, which fully determines the list change, so they merge too
(`viewerBlocked` appends it lowercase unless listed or at `MAX_BLOCKED_VIEWERS`, as the
server's guarded UPDATE does; `viewerUnblocked` filters it out). Blocking also deletes the
viewer's tasks, so it invalidates `task.list` (inactive on Moderation: no request).
The task board (`task-manager.tsx`) takes the full width.
Its add form is `AddTaskForm`, which owns the draft and `task.create`, so a keystroke renders
only the form, never the rows; its one prop is the board's input ref, which the empty state's
"Add a task" and the focus restore use (`task-board-structure.test.ts`). Each row is a `TaskRow`
with stable props: the task, primitive busy flags (the row guards its own clicks) and callbacks
built from each mutation's stable `mutate` — TaskManager never holds a whole `useMutation` /
`useQuery` result (new objects every render), the failed first load reads `isFetching` in its
own child observer, and the row that takes focus after a removal is read from the rendered rows
at click time — so a row action or a chat `!task` re-renders one row, not the board.
The setup checklist's URL handoffs stay separate (Show/Copy only). Rows are `min-h-11`: checkbox, then
the task text (full wrap, no clamp, `wrap-anywhere`, `dir="auto"`) and a meta line
(`data-slot="task-row-meta"`: status chip slot + `TaskRowControls`)
that sits under the text below `sm` and beside it from `sm`. Chips: "Focus" (pulsing accent,
the focus row also gets the `bg-primary/5` tint) and "Started" (idle, half-lit `dot="half"`
◐); pending has none. Status actions come from the pure `taskRowActions` (`lib/task-utils.ts`):
pending → Start (+ Make focus, menu only), started → Make focus (`task.activate`) + Pause,
focus → Pause. Start is off when the author already holds a focus plus
`MAX_STARTED_PER_AUTHOR` started (`isAtStartCap`, tooltip "3 in progress — finish or pause
one"). On a hover pointer they are hover-revealed icon buttons beside Remove and a ⋯ menu;
on a coarse pointer the icons are `pointer-coarse:hidden` and the 44px ⋯ menu (every action
plus Mark done and Remove, `pointer-coarse:min-h-11` items) is the way in — no swipe or
long-press. They wait for the server and invalidate `task.list` like the other row writes
(one request per click; a row's status actions are off while one is in flight); no new poll. The clock is `formatClock`
(`MM:SS`, `H:MM:SS` from an hour up, also on the overlay and Theme Center preview) sized by
`.timer-digits` against its `@container` (`clockEm`), so `24:00:00` fits at 320px; a long
phase label truncates in `TimerPhaseChip` (`title` = full label). Author groups fold (Collapsible, component
state only), and "Clear done (N)" / "Clear all (N)" live in the "Task board options" menu,
each opening its confirm. The bot's status appears once, as the header chip that links to Bot settings.
The per-section placeholders in `dashboard-skeleton.tsx` (and the client-navigation
`DashboardSkeleton` built from them) repeat these shapes box for box; `dashboard-layout.test.ts`
pins them.
**Bot settings** (`/dashboard/bot/*`): `bot/layout.tsx` is synchronous and data-free — the
h1 and the sticky `<nav aria-label="Bot settings sections">` (`components/bot-settings/
bot-section-nav.tsx`, sections from `lib/bot-sections.ts`, `aria-current="page"`, links
`prefetch={false}`) paint with the page. Below `bot/loading.tsx`, the route group's
`(sections)/layout.tsx` holds the shell on `loadBot` (`loadAsOwner(streamBot)`, ONE
streamed `config.get,user.me` batch, waited on for at most `SECTIONS_READY_MS`) into a
`HydrationBoundary` (Progressive sections, above). Each card of a page is a `BotSection`
(`(sections)/bot-data.tsx`) that names the queries it reads and gets them through
`useBotConfig()` / `useBotUser()`; every card and its placeholder draws the one `SettingsCard`
frame (`components/bot-settings/settings-card.tsx`, title in `PANEL_TITLE_CLASS`; pinned by
`bot-settings-layout.test.ts`): Overview = `user` (the arrangement, account and console
cards) with the live controls a nested `config` section; Commands and Moderation's Blocked
viewers = `config` only (Moderation's static mod-command legend sits outside the boundary);
Replies = both. Their observers set `refetchOnMount: false` (a sub-page switch mounts them
afresh; past `QUERY_FRESH_MS` a mount would refetch), and a query that failed shows
`QueryError` in its card, never editors over defaults. A header link's prefetch stops at
the loading boundary, so it never reaches the api, and a sub-page switch is one web-worker
RSC request (no api).
Pages: **Overview** (`(sections)/page.tsx`: `BotLiveControls` — mute, Task/Timer switches via
`lib/use-command-group-switch.ts`, which saves ONE flag on flip through `useInstantSetting`, and "n of 200 blocked ·
Manage"; `BotConsoleCard` "Run the bot"; `BotAccountCard`, first while no account is
connected; handles the bot OAuth `?bot=` return), **Commands** (`commands/`: per group a card
with its instant switch over a `CommandTable` — command, usage, Everyone/Mods, aliases live
from the alias draft via `aliasesByTarget`; an "Always on" table for the meta commands; the
alias editor, whose Save bar sends only `{ commandAliases }` → "Aliases saved"), **Replies**
(`replies/`: a Task / Timer replies switcher over `MessageEditor`, whose group headers name
their commands (`TASK_/TIMER_MESSAGE_GROUP_COMMANDS` in `lib/message-fields.ts`, also matched
by the filter); its Save bar sends only `{ task, timer }` → "Replies saved"), **Moderation**
(`moderation/`: `BlockedViewersCard`, filter past `BLOCKED_FILTER_THRESHOLD`). Below `sm` the
`SaveBar` is two rows (status, then full-width Reset / Save); `index.css` raises
`--save-bar-clearance` to match, and one `body:has([data-save-bar])` rule pads the page by
that clearance while the bar shows (pages add no bottom padding of their own).
`config.updateBotSettings` takes any non-empty subset (`definedValues`, like `updateStyles`), so
a page never writes another page's draft. Each page with a draft mounts its own
`UnsavedChangesGuard`, which also guards the sub-nav links.
**Theme Center** (`/dashboard/styles`, `styles-page.tsx`): "1 · Start from a preset", then
"2 · Customize" — the editor column (`lg:flex-1`) beside a sticky `lg:w-96` preview rail (capped
above the Save bar via `--save-bar-clearance`). The preview is first in the DOM
(`lg:flex-row-reverse`): below lg it is a sticky bar under the header with a Show/Hide button
(collapsed by default; when open the 16:9 scene spans the bar, a close-up is capped at
`max-w-64`). No entrance animation: the page
arrives finished (shell hold, above), or, when `config.get` misses the deadline, fills in over
its same-shaped `StylesSkeleton` (Progressive sections). The preview (`theme-center/style-preview-panel.tsx`) renders the REAL
`TimerDisplay` / `TaskListDisplay` client-side (no polling) over `lib/preview-session.ts` —
`DEMO_SESSION`'s tasks and countdown, so the preview, landing and docs agree. It is a 16:9
stream canvas: a 1920×1080 logical scene (`STREAM_CANVAS`) scaled down whole with
`AutoScale`, both overlays at true size and a usual spot (`previewSceneLayout`: tasks on the
700×800 source down the left, the timer top right on a source sized to its `dimensions` via
`timerSourceSize`, 300×300 for `%`/`vw` lengths), each source's inner markup matching its
overlay page. "Preview timer" / "Preview tasks" (`aria-pressed`) select a source (an
`outline-link` outline outside its box, as in OBS); the toolbar UNDER the canvas holds
Play/Pause, the size readout and the "Close-up" toggle (the selected source alone, shaped to
its aspect). Nothing is drawn over the canvas. Backdrops dark / light / bright / checker are CSS classes in
`index.css` (`preview-scene-*`, `bg-checker`), deliberately outside the palette. The preview's
header chip is the page's dirty indicator ("Previewing unsaved changes" / "Matches the saved
theme"); `SaveBar` takes `label` and `saveHint` (Theme Center: "Unsaved — not on stream yet",
"Saving updates both OBS overlays", the Save button's description).
Editor layout: `ThemeBrowser` is a `grid-cols-2 md:grid-cols-3 xl:grid-cols-6` radiogroup
("Theme presets") with roving tabindex from `useRovingGrid` (`lib/use-roving-grid.ts`, shared
with the icon pickers): arrows move focus only (`nextGridIndex` in `lib/grid-navigation.ts`,
columns read from the live grid), and the tab stop is derived, never synced in an effect: the
focused item while focus is inside the group, else the checked one, so Tab re-enters on the
checked radio. Tabs "Timer style" / "Task style" / "Phase labels";
`TabsTrigger` takes `dirty` (`UnsavedDot`: amber dot + sr-only "(unsaved changes)", the same
marker the Replies tabs and reply group headers show). The two style editors
are thin wrappers over `theme-center/style-sections-editor.tsx`, which renders
`TIMER_STYLE_FIELDS` / `TASK_STYLE_FIELDS` from `lib/style-sections.ts`: every style leaf
path has exactly one field and one section (Colors · Typography · Layout · Opacity; Colors
opens first) plus a `group` (fieldset legend). `style-sections.test.ts` holds both lists to
`leafPaths(DEFAULT_*_STYLES)`, so a new style key must get a field. Every edit is an
updater: `onChange` is the page's `useState` setter (`Dispatch<SetStateAction<T>>`), a row
sends `prev => setAtPath(prev, path, value)` and a section reset `prev => resetSection(…)`,
and each section menu gets its id plus the stable `setPendingReset`. So no row or menu
callback closes over the draft, and the compiler reuses each unchanged row's control element
and each section menu: an edit re-renders only the controls whose value, hint or disabled
state changed (`style-sections-editor.test.ts` pins the updaters). Rows are
`theme-center/field-row.tsx`: label (plus an optional one-line `hint` from the field list)
on the left, every control in ONE fixed `w-44` column right after it — a color is one
bordered field (swatch square + hex), a length one mono field showing its own unit (no
unit label; ArrowUp/Down nudge a single length via `stepLength` in `lib/style-fields.ts`,
held inside the field's `limit`, which `withLengthLimits` copies from `style-limits` by
path; `lengthFieldError` gives the inline error naming the range, and the page's
`updateStylesInput.safeParse` blocks Save). Sliders take their min/max from the
`*_NUMBER_LIMITS`. The bullet and tick are `kind: "icon"` fields: `IconPickerRow`
(`theme-center/icon-picker.tsx`, a full-width 7-column radiogroup, roving tabindex via
`useRovingGrid`) over the overlay's own `OverlayIcon` (`components/overlay-icon.tsx`,
named lucide imports only). Phase labels count with `phaseLabelBudget` (`ByteBudget`
shows characters or bytes, whichever is tighter).
Each group fieldset caps at `max-w-md` and the groups flow into two CSS columns from the
`@2xl` container width (a container query: the editor's width depends on the preview rail,
not the viewport). `SectionGroup` takes a
`menu` (rendered beside, not inside, the toggle button); each section's menu "Reset section"
→ `resetSection` (to the Default preset's values), and the page's "Theme options" menu →
"Reset theme to Default"; both confirm and only change the draft.

**Design tokens are generated.** `design-system/tokens.json` → `design-system/scripts/render.ts`
(pure) + `generate.ts` (I/O) → `apps/web/src/tokens.generated.css` (imported by `index.css`)
and `apps/fumadocs/src/app/tokens.generated.css` (imported by `global.css`, which maps it onto
the `--color-fd-*` / `--bg-*` / `--txt-*` names), plus `apps/web/src/tokens.generated.ts`:
`SCHEME_HEX`, the background, foreground, muted-foreground and input colors of both schemes as
sRGB hex (`oklchToHex` at generation; a translucent token keeps its alpha), for where a CSS
variable can't reach — the manifest, the root `viewport` theme colors, `lib/theme-color.ts`
and `global-error.tsx`. It is the only place a background hex may be spelled out
(`token-bypass.test.ts`). The share card takes its palette the same way:
`packages/overlay-kit/src/share-card-colors.generated.ts` (`SHARE_CARD_COLORS`, the dark
background, card, foreground, muted-foreground, border and link as hex, since next/og can't
read CSS variables; `share-card.test.ts` allows no other color on the card). The root
`bun run tokens` also rewrites `apps/web/public/manifest.webmanifest`. Edit `tokens.json` and run `bun run tokens`;
never edit a generated file (`design-tokens.test.ts` and the CI drift step fail). The console classes
(`.panel*`, `.console-label`, `.console-rule`, `.bg-grain`) are generated into both from one
body (`renderConsoleClasses`; app: `--border` edge in `@layer utilities`, docs: `--hairline`,
unlayered, literal rem radii); `.bg-checker` stays per site (light in the app, dark in docs). The docs twin
has no radius scale (fumadocs-ui compiles its own `rounded-*` against it); fonts stay
hand-written in both stylesheets (they wrap next/font variables). Palette contrast (AAA / AA /
3:1 per pairing, `design-system/contrast.md`) is asserted by `tokens-contrast.test.ts`; it,
`theme-contrast` and `obs-contrast` share the WCAG math in `lib/__tests__/helpers/wcag.ts`.
**Installable app + touch.** `/manifest.webmanifest` is a committed static asset
(`public/manifest.webmanifest`, `_headers`: 1 day + SWR + nosniff), written by
`bun run manifest` (`apps/web/scripts/write-manifest.ts`; the root `bun run tokens` runs it
too, so the token drift check covers it) from `lib/web-manifest.ts`, the source, which
`manifest.test.ts` holds it to — never a Next metadata route, which the Worker would answer
with max-age=0 on every fetch (standalone,
`start_url` `/dashboard`, background and theme color = `SCHEME_HEX.dark.background`, the dark
`--background` as generated hex) with PNG icons in `public/icons/` (192, 512, maskable 512 —
logo inside the inner 80% on the dark background) plus `public/icons/apple-icon.png` (180×180,
opaque). The favicon is `public/icons/icon.svg`; root metadata declares both static icons,
and the `/icons/*` asset rule caches them for a day. Only the `(app)` layout links the
manifest and the `appleWebApp` tags, so overlay and bot loads never fetch it. The root
`viewport` export sets
`viewportFit: "cover"`, `colorScheme`, and per-scheme `themeColor` (the SSR fallback;
`components/theme-color-sync.tsx`, mounted by `(app)`, rewrites the tags from next-themes'
`resolvedTheme` via `lib/theme-color.ts`); the header, main, footer, save bar, and toasts
pad with `env(safe-area-inset-*)` on the bottom and both sides. **No service worker**: install
doesn't need one and an offline live dashboard would only show stale state. Touch
conventions: hide hover-revealed controls with `can-hover:opacity-0` (custom variant on
`@media (hover: hover)` in `index.css`), never a width breakpoint — `lg:opacity-0` hid them
on touch tablets; size touch targets with the built-in `pointer-coarse:` variant
(`ui/button.tsx`, `ui/input.tsx`). `touch-targets.test.ts` and `manifest.test.ts` pin it.

### Reuse, libraries & UI workflow

DRY is not just the API layer. Before writing a new web component or helper, grep for an
existing home and reuse it:

- **UI primitives** — `apps/web/src/components/ui/` (button, card, alert-dialog, input,
  label, select, tabs, tooltip, switch, slider, dropdown-menu, collapsible, skeleton,
  sonner, callout). Reuse these instead of hand-rolling markup; add a primitive here when a pattern
  repeats (e.g. a destructive callout) rather than copy-pasting it. `ui/button.tsx` also exports
  the class recipes for controls that aren't a `Button`: `linkVariants` (`prose`: underlined
  `text-link` inside copy; `proseOnTint`: underlined `foreground` on a tinted callout, AAA where
  `text-link` is not; `quiet`: the Footer Convention) and `focusRing` (the keyboard ring for
  hand-rolled triggers, chips and links); `link-focus-recipes.test.ts` fails on a hand-typed
  `focus-visible:ring-2` or prose-link string outside `ui/`. Shared recipes live beside
  their primitive: `menuItemRecipe` (dropdown-menu), `segmentedTrack` / `segmentedItem` and
  `UnsavedDot` (tabs).
- **Shared components** — `confirm-dialog`, `save-bar` (takes `blockedReason` to disable
  Save when the server's input schema would reject the payload), `status-chip`,
  `unsaved-changes-guard`, `auto-scale`, `loader`, `query-error`
  (failed first load — never render editors over defaults), `secret-url-row`, `app-toaster`
  (the one toast host, `(app)` layout only), `page-header` (`PageHeader` /
  `PageHeaderSkeleton`: the dashboard pages' header band and the skeletons' copy of it, bars in
  the live line boxes; `page-header.test.ts` keeps the h1 recipe there).
- **Specs** — every component has a spec in `design-system/components/` (frontmatter
  `source:` + `tokens:`; README holds the page → components map), and
  `apps/web/src/lib/__tests__/spec-catalog.test.ts` enforces it: a new, renamed or moved
  component, or a changed overlay default, fails until its spec moves with it.
- **Error handling** — `lib/trpc-errors.ts` (`describeTrpcError`: transport failures get
  one fixed "can't reach the API" message and a shared toast id; a lapsed sign-in reads
  "Your sign-in expired"), `lib/query-error-toast.ts` (the global QueryCache handler; honours
  `meta.silent`; a server error's toast id is its query hash, so a sustained 5xx replaces its
  toast; `toastAuthLapsed` / `toastMutationAuthLapse` for a lapsed sign-in),
  `lib/auth-lapse.ts` (lapse detection, `fetchRpc`, `authLapseLink`, `shouldRetryQuery`; see
  Real-time = polling), `lib/validation-errors.ts` (`formatMutationError`, `describeIssues`,
  and `toastMutationError(action)`: EVERY mutation's `onError` toast, `Couldn't <action>: <why>`,
  sharing the outage toast id on a transport failure so clicks during an outage never stack;
  `validation-errors.test.ts` fails on a hand-rolled `Couldn't …` error toast).
  Each route group has an `error.tsx` boundary.
  `app/not-found.tsx` is the themed 404 for every unmatched URL: a static server component
  (no `headers()`/`cookies()`/session read, so `/_not-found` stays prerendered), one
  `<title>` through the root template, and a `prefetch={false}` link home (a prefetch of `/`
  renders the `(app)` layout's session check, an api request).
- **Draft editors** — a page with a Save bar keeps its draft in `useDraft` and saves with
  `useSettingsSave` (`lib/use-draft.ts`; Theme Center, Replies, Commands): the draft beside its saved
  snapshot, dirty derived by `equals` (deep by default), a save that commits the snapshot it
  SENT (an edit made while the request is in flight stays dirty), the answer merged into
  `config.get` through `lib/config-cache.ts` (never invalidate-then-refetch), and the blocked,
  failed and "<Noun> saved" toasts. The reducer and the save flow are React-free and
  node-tested (`use-draft.test.ts`). Commands passes its own key/value `equals` (alias row ids
  are client handles); e2e `50-bot-settings` pins the in-flight rule with a slowed save.
- **Lib helpers** — `lib/utils.ts` (`cn`), `timer-utils` (`resolvePhaseDuration`,
  ms-from-state), `task-utils` (`groupTasksByAuthor`), `status-tones`, `config-types`;
  overlay geometry/formatting (`formatClock`, `cycleLabel`) in `@dirework/overlay-kit`, which
  also holds `BRAND` (the one tagline/description for metadata, docs hero, share cards) and
  `DEMO_SESSION` (the example session every mock and card renders; its bot replies are held
  to the real defaults by `apps/web/src/lib/__tests__/demo-session.test.ts`). The share card
  is `ShareCard` from `@dirework/overlay-kit/share-card`, never a copy (`share-card.test.ts`
  pins both renderers and keeps the `.` entry import-free, so it stays dependency-free). The
  web app has NO `opengraph-image` route: `apps/web/scripts/render-og.ts` renders the card
  with `next/og` into the gitignored `public/og.png` at the start of `build` and
  `build:worker`, Workers Static Assets serve it (`_headers`: 1 day + SWR; `smoke:worker`
  checks it), and the root metadata's `openGraph.images` / `twitter.images` point at it
  (`lib/og-image.ts`). Nothing under `apps/web/src` may import `next/og`
  (`og-image.test.ts`): its resvg/yoga wasm and font cost the Worker ~760 KiB gzip, and
  needed three build workarounds (a wasm specifier rewrite, a `.bin` esbuild loader in
  `alchemy.run.ts`, a wrangler Data rule in the smoke config) that the same test keeps out;
  `WORKER_BUDGET_KIB` (1600) is low enough that og's renderer could not return unnoticed. The docs
  site (a static export, no Worker) keeps its `opengraph-image.tsx`.
- **Constants** — timer/config defaults come from `@dirework/db/defaults` (re-exported via
  `@dirework/api/config-shared`); never re-type `25*60*1000` etc. The M1/M3/M4 "don't
  duplicate" rules apply to the web component layer too, not only services/config.
- **Design tokens** — never use arbitrary values for type/tracking/z/widths (or raw
  Tailwind palette classes of any hue — `zinc-*`, `emerald-*`, `red-*` …, or a hex color in an inline `style` prop): use the
  tokens (`text-2xs`, `tracking-label`, `z-(--z-header)`, `max-w-content`, `w-editor`,
  `h-header`, `bg-obs-window` …), or `SCHEME_HEX` from `@/tokens.generated` where only a
  literal works, or `apps/web/src/lib/__tests__/token-bypass.test.ts` fails. Its allow-list
  only shrinks.

Skills to use (they exist globally, not in-repo):

- **`/frontend-design`** — invoke when building new UI, so components are distinctive and
  production-grade, not generic.
- **`/uiux-review`** — run before shipping any UI change (NN/g heuristics, accessibility,
  visual hierarchy).

Libraries: prefer a good, well-maintained library over a hand-rolled solution when it
genuinely fits — don't reinvent. But climb the ladder first: platform/stdlib → an
already-installed dependency (see the `catalog` in root `package.json`) → a new library.
Skip adding a dependency only when a few lines clearly beat it. New shared version pins go
in the workspace catalog.

### Hydration Safety

Mounted-state pattern for client-only values (next-themes); controlled props on Base UI
Switch placeholders pre-mount; `suppressHydrationWarning` on clock-derived text: the
time-of-day greeting and date, the footer year, and the dashboard countdown
(`TimerInstrument`'s digits and rail fill). A hard load mid-session hydrates the countdown
at a different second than the Worker rendered it, and that text mismatch (React #418)
would make React discard the whole timer console's server HTML and client-render it; with
the flag the server's digits stay until the displayed second next changes
(`hydration.spec.ts` runs the browser clock 2s ahead to pin it).
The theme is applied before first paint by a static inline script in the root layout's
`<head>` (`lib/theme-init.ts`, kept in sync with the next-themes props in
`providers.tsx`, which only the `(app)` layout mounts), and `html` carries the theme background and `color-scheme`, so a
streamed dark page never paints white first. Pre-mount theme placeholders (the header
`ModeToggle`) style themselves with `dark:` classes off that class rather than guessing.
`TimerProvider` seeds its editable minutes lazily (`useState(() => …)`) from the hydrated
`config.get`, so server and first client render agree on the configured durations (no
"25:00" → configured-minutes flash); its seeding effect remains only for the
failed-prefetch fallback.
**No context update may reach a streamed page before it hydrates.** React batches streamed
Suspense reveals (up to ~300ms after first paint); an update that reaches a boundary still
waiting for its reveal makes React discard the server HTML and client-render it — silently in
production, with both copies in the DOM until the reveal runs. next-themes' context value
flips right after hydration whenever the OS scheme differs from the app theme, so its
provider wraps only a bridge (`components/theme-provider.tsx`) that copies its value into a
stable store (`lib/theme-store.ts`); read the theme with `useAppTheme()`, never next-themes'
`useTheme` (a test pins both). e2e: `watchHydration` + `expectNoHydrationErrors`
(`packages/e2e/tests/helpers.ts`) fail on any page error and on a client-generated useId
(`_r_`) inside `<main>`; `hydration.spec.ts` holds React's reveal back to make the race
deterministic. The smoke/e2e wrangler config sets `keep_names: false` like the deploy bundle,
else esbuild's `__name` helper leaks into next-themes' `fn.toString()` inline script.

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
`apps/fumadocs/out` that verify.yml builds first; dark + light, desktop + phone; skips locally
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
  deploy gate cannot drift from the PR gate. `build` is skippable via the `run-build`
  input, the Playwright suite via `run-e2e` (see Testing); `upload-docs` also builds and
  uploads the verified docs static export for Pages.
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
Alchemy). That script deploys BOTH Workers from the one build: migrations, the api (connected
Worker), the web build, then the web Worker with `WRANGLER_CI_OVERRIDE_NAME` /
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

- `main` — production (deploys on push)
- `dev` — development branch; PR to `main` for releases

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

## Code Review Rules

Reviewers (Codex `@codex review`, humans) check every PR against these. Each rule
points at the section above that explains why. Flag a violation as P1 unless noted.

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

## Footer Convention

Both the web app and docs site use the same footer format:
`© {year} DireWork by MrDemonWolf, Inc.` — both names are links (no underline,
font-medium, hover highlight; in the web app that is `linkVariants({ variant: "quiet" })`). "DireWork" → GitHub repo, "MrDemonWolf, Inc." →
mrdemonwolf.com. Both read the URLs and the owner name from `BRAND.links.repo` /
`BRAND.owner` (`@dirework/overlay-kit`), never a literal.

- Web app: inline in `apps/web/src/app/(app)/layout.tsx`
- Docs: shared `Footer` component in `apps/fumadocs/src/components/footer.tsx`

## README Convention

The README follows the MrDemonWolf format (see `mrdemonwolf/fluffboost` for reference).
Section order: Title with tagline, Description, Features, Getting Started, Usage, Tech
Stack, Development (Prerequisites, Setup, Scripts, Code Quality), Deployment, Project
Structure, License badge, Contact, Footer. No emojis. Bold feature names. Aligned tables.
Code blocks with language tags.
