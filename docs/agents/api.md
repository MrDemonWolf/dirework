# API, tasks, stats and validation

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
