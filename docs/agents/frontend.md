# Theme Center, dashboard and UI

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

## Footer Convention

Both the web app and docs site use the same footer format:
`© {year} DireWork by MrDemonWolf, Inc.` — both names are links (no underline,
font-medium, hover highlight; in the web app that is `linkVariants({ variant: "quiet" })`). "DireWork" → GitHub repo, "MrDemonWolf, Inc." →
mrdemonwolf.com. Both read the URLs and the owner name from `BRAND.links.repo` /
`BRAND.owner` (`@dirework/overlay-kit`), never a literal.

- Web app: inline in `apps/web/src/app/(app)/layout.tsx`
- Docs: shared `Footer` component in `apps/fumadocs/src/components/footer.tsx`
