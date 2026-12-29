# Overlays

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
