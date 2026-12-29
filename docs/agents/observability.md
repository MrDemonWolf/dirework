# Logs, telemetry and health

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
