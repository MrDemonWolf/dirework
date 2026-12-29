# Polling, deploy reload and lapsed sign-in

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
