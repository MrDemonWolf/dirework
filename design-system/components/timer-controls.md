---
source: apps/web/src/components/timer-controls.tsx
tokens: [color.scheme, color.phase, radius, tracking, font.size]
---

# Timer Controls

## Purpose

The dashboard timer console (`dashboard/dashboard.tsx`): the hero clock, its transport and the
session settings. Five exports share one context so the per-second countdown re-renders only
the instrument. The console opens with a one-line header (the "Timer" `h2` with
`TimerPhaseChip` beside it); on `lg` it is then a `grid-cols-5` panel: `TimerInstrument` in
3/5, and in 2/5 `TimerTransport` with the owner's active task under it ("Now", from the
cached `task.list`, rendered by the dashboard), `TimerSettings` and `ObsSources`.

## Anatomy

- `TimerProvider` owns the `timer.get` poll (`DASHBOARD_TIMER_QUERY_OPTS`), seeds the editable fields once from `config.get`, holds the
  start / pause / resume / skip / reset mutations, and formats the settings summary from the
  SAVED config (`formatSessionSummary` in `lib/session-summary.ts`, `TIMER_CONFIG_DEFAULTS`
  for anything missing). Each mutation answers with the timer as it stands after the write,
  and `applyTimerResult` (`lib/timer-cache.ts`) writes that answer into the `timer.get` cache
  after cancelling any read still in flight: one request per click, no re-read (a null
  answer, nothing changed, re-reads once). The context value carries only each mutation's
  stable `mutate` + `isPending` (never the `useMutation` object, which is new every render),
  so a blur autosave or an OBS tab / preview toggle doesn't re-render the four consumers
  (`timer-context.test.ts` compiles the provider and checks its memo guards).
- `TimerPhaseChip`: a `StatusChip` with the streamer's phase label (keyed, `chip-swap`) and
  the `sr-only` live status line, beside the console heading. A long custom label ends in an
  ellipsis (the chip never outgrows the header row) with the full text as its `title`.
- `TimerInstrument`, top to bottom: tabular `font-heading` digits (`formatClock`: `MM:SS`,
  `H:MM:SS` from an hour up) sized by `.timer-digits` (index.css): the `text-7xl` /
  `lg:text-8xl` sizes, capped at `96cqi / --clock-em` of the instrument's `@container`
  (`clockEm` in `lib/timer-utils.ts`), so `24:00:00` fits a 320px phone; over a
  phase-tinted radial glow (`TIMER_PHASE_COLOR`, 14%); a `h-1.5` phase rail (a full-width fill
  slid in with `translateX(progress - 100%)` and a 1 s linear `transition-transform`, clipped
  by the `overflow-hidden` track: compositor-only, never a width animation); cycle dots (or a
  `01/12` mono counter above 10 cycles). While idle the dots preview the planned run, every
  dot hollow (`border-muted-foreground/70`, 3:1 on the card), or "12 pomos" above 10.
- `TimerTransport`: `[Start] [Skip] | [Stop]`. One primary `h-12` button, then, only while a
  run is in progress, `size-12` Skip and Stop icon buttons split by a hairline. The primary
  button may shrink (`min-w-0 flex-1`, truncating label) so Skip and Stop fit a 320px phone.
- `TimerSettings`: a `SectionGroup` "Edit session settings", folded by default, whose `summary`
  reads `FOCUS 25m · BREAK 5m · LONG 15m · EVERY 4` (each pair kept on one line). While a run
  is in progress it shows a "Locked" chip and "Stop the timer to change these." Five label /
  number input / unit rows (Focus 1-120 min, Break 1-60 min, Long break 1-60 min, Every 2-20
  pomos, Pomos 1-99, from `TIMER_FIELD_LIMITS` in `@dirework/api/config-defaults`): a flex row below `sm` (the label wraps, the unit slot is fixed), a
  `6.75rem 4.5rem auto` grid from `sm`.

## Props and variants

| Export | Props | Notes |
|---|---|---|
| `TimerProvider` | `children: ReactNode` | Must wrap the other four |
| `TimerPhaseChip` | none | Throws outside `TimerProvider` |
| `TimerInstrument` | none | Throws outside `TimerProvider` |
| `TimerTransport` | none | Throws outside `TimerProvider` |
| `TimerSettings` | none | Throws outside `TimerProvider` |

Primary button by state: idle / finished = "Start" (default variant), paused = "Resume"
(default), running = "Pause" (outline). Phase colors: work = success, break / starting =
primary, long break / finished = cornflower, paused = warning, idle = muted.

## States

Idle (work length shown, rail hidden, hollow dots), starting, work, break, long break, paused
(amber, no pulse), finished. Pending mutations disable their button but keep it focusable; a
transport action stays pending until its answer is in the cache, so the primary button turns
from Start to Pause with the answer and never shows its old label enabled.
Settings autosave on blur (clamped and rounded, no-op blurs skipped, "Timer settings saved"
toast) and are disabled while a run is in progress. The folded summary shows the saved values,
not unsaved field edits. Failures toast `Couldn't <action> the timer: ...`.

## Accessibility

- `role="status" aria-live="polite"` span announces "Timer: <phase>" on every phase change.
- The primary button is one element for Start / Pause / Resume, so focus survives state
  changes; when stopping unmounts Skip and Stop and focus falls to `<body>`, it moves back to
  the primary button.
- The cycle dots are an `img` named "Pomodoro 1 of 4" during a run and "4 pomodoros planned"
  while idle.
- e2e pins: button "Start" (exact), button "Stop timer" (opens an `alertdialog` whose confirm is
  also "Stop timer"), `img` "Pomodoro 1 of 4" for the cycle dots, the `1/4` text, the digits,
  and, at 320px, the "Edit session settings" button (by regex: its name carries the summary
  while folded) and the "pomos" unit. Skip is `aria-label` "Skip phase" with a tooltip.
- Each settings field has a `Label` and an `sr-only` help span wired by `aria-describedby`; the
  tooltip is only the pointer surface.

## Do / Don't

- **Do** keep the countdown inside `TimerInstrument` (`useTimerCountdown`); ticking in the
  provider re-renders every consumer.
- **Do** keep `suppressHydrationWarning` on the digits and the rail fill: both read the clock,
  so a hard load mid-session can hydrate a different second than the server rendered, and a
  text mismatch makes React client-render the whole console (docs/agents/rendering.md "Hydration Safety").
- **Do** confirm Stop via `ConfirmDialog`; it discards the run.
- **Do** keep the transport and settings rows inside a 320px phone (`90-mobile.spec.ts`).
- **Don't** add a second `timer.get` poll; reuse the shared options.
- **Don't** invalidate `timer.get` after a transport action: its answer is the new state, so
  write it with `applyTimerResult` (a re-read costs 2 more Worker requests per click).
- **Don't** treat the UI bounds as validation; `updateTimerConfigInput` is the authority.
