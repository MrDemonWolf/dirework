# Rendering, hydration and providers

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
