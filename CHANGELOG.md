# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### December 2026 fixes

- **Claiming an instance works again.** Twitch began refusing sign-in with
  `insufficient_scope`, because better-auth asked for the email address without the scope for
  it. DireWork now asks only for your login name and avatar. (#331)
- **Security updates.** better-auth 1.7.30 and vite 8.2.6 clear the open high and critical
  advisories. better-auth no longer checks Twitch's signature on the sign-in token, so DireWork
  does it itself.
- **Faster CI.** The Verify pipeline runs its checks, docs and Worker jobs in parallel.
- **Smaller agent guide.** `AGENTS.md` is a short index; the detail moved to `docs/agents/`.
  Finished migration notes and old reviews are gone from `docs/history/`.

### Frontend audit (November 2026)

The frontend audit's waves (#243 to #317): lighter pages, fewer requests, fixes found along the
way, and one home for each shared piece. Nothing here needs a migration or a new setting.

#### Performance
- **Lighter OBS overlays and bot page.** The overlays and the bot page no longer download the
  database schema, zod, the Theme Center presets, the class-merging library, the toast system,
  the theme switcher or the dashboard's API client. The blank bot widget no longer downloads
  the dock's panel, dialogs and buttons either: only `?view=dock` loads them. An overlay's
  first load drops from about 244 to 177–182 KiB (gzip) and the bot page's from 280 to 187.
  (#255, #260, #261, #297, #315)
- **Lighter landing and claim pages.** The home and claim pages skip zod, the account menu and
  the sign-in client until they are used: from about 318 to 205 KiB (gzip). (#260, #280)
- **The bot page and its dock render less.** A cleared chat error no longer re-renders the
  widget every second, chat lines no longer re-render it for counters only the dock shows, and
  the dock's uptime clock ticks on its own instead of redrawing the whole panel. The bot page
  and the alias editor compile under the React Compiler again. (#301, #304, #308)
- **Settings and timer buttons cost one request.** Start, Pause, Resume, Skip and Stop, Theme
  Center saves, bot replies and aliases, the timer settings and the live bot switches put the
  server's answer straight into the page instead of asking for it again. Coming back to a
  hidden dashboard refreshes the timer in the same request as everything else, and Bot
  settings reuses the bot page URL it already has. (#271, #284, #290)
- **Faster owner pages, cheaper landing.** The dashboard, Theme Center and Bot settings check
  the session and start loading their data at the same time, and a visitor without a session
  cookie costs no session lookup. The Theme Center shows its skeleton after 0.8 seconds when
  the API is slow instead of a blank page, and going back to a section opened in the last 30
  seconds is instant. (#262, #279, #293)
- **The dashboard redraws less.** Typing a task redraws only the form, a row action or a new
  chat task redraws only its row, the timer console skips redraws on autosave and preview
  toggles, its progress rail moves on the GPU, and Theme Center edits redraw only the row being
  changed. (#264, #267, #289, #299)
- **Overlays measure less.** The timer overlay fits its text once on mount instead of three
  times, and the task overlay no longer forces an extra style pass after hiding rows. (#269)
- **Fewer Worker requests for static files.** The version check, the favicon, the Apple touch
  icon and the install manifest are static files now, and the share card is a PNG rendered at
  build time, which takes the image renderer out of the web Worker (about 760 KiB smaller
  compressed). (#277, #286, #294, #303)
- **Faster docs search, lighter docs screenshots.** Search starts loading its index when you
  open it, and the screenshots are lossless WebP, 58% smaller. (#272)

#### Fixes
- **Open overlays and bot pages pick up new deploys.** An OBS source or bot page left open
  across a deploy reloads once, between commands and never mid-countdown, and an open bot page
  learns a new built-in command within the hour. (#243, #316)
- **A crashed bot page goes straight back on chat.** Its restart keeps the same chat lease
  instead of standing by for minutes behind its own crashed copy. (#248)
- **An open dashboard stops when your sign-in ends.** It shows one "Your sign-in expired"
  toast with a Reload button instead of retrying every few seconds, and a refused request is
  no longer retried. (#252)
- **Fewer background requests.** The new-version check runs only in a visible signed-in tab,
  and the OBS live preview pauses while its tab is hidden. (#246, #249)
- **No loading flash on the home page.** The home and claim pages arrive finished in one
  paint, and a signed-in owner is redirected straight to the dashboard. (#263)
- **Reloading mid-countdown keeps the timer console.** It no longer redraws the whole console
  when the browser's clock disagrees with the server's by a second. (#245)
- **A real 404 page, and a crash page that stays off the stream.** A bad link opens a themed
  "Page not found" page; on an overlay or the bot widget both it and the crash page paint
  nothing, and the crash page names itself in the tab. (#274, #287)
- **Live controls always confirm.** Flipping mute, the Task or Timer commands, or "Who can add
  tasks" and leaving right away still shows the confirmation. (#309)
- **One mutation error toast.** Every failed dashboard action says "Couldn't <action>: <why>",
  and during an API outage repeated clicks update one "Can't reach the DireWork API" toast
  instead of stacking new ones. (#305)

#### Security
- **Owner pages no longer carry the session token**: signed-in pages get only the name,
  avatar and owner flag they show. (#250)
- **Inline event handlers can't run**: the Content Security Policy refuses `on…=`
  attributes on every page. (#251)
- **Next.js 16.4.5 and OpenNext 1.20.16**, Next's November 3 security release (none of its
  advisories was reachable here), with a test that refuses a lone Next or adapter bump.
  (#244, #247)

#### Accessibility
- **Loading screens speak up**: the dashboard, Theme Center and Bot settings skeletons tell
  screen readers the page is loading. (#282)
- **Tab returns to the checked preset** after arrowing through the Theme Center's preset
  gallery, as it already did in the icon pickers. (#266)
- **One link look and one focus ring**: links in copy are link-blue and underlined, and
  hand-built controls share the same 2px keyboard focus ring. (#292)

#### Design
- **One look for shared pieces.** Menus, select lists and tooltips open on one popover surface;
  tabs and segmented choices mark the selected option the same way; every unsaved marker is the
  same amber dot; status chips and their placeholders match in size; every Bot settings card
  shares one frame; and every page header, kicker and Save-bar padding follows one rule, with
  Theme Center no longer labelling itself twice. (#265, #270, #278, #291, #306, #312, #314)
- **A useful account menu**: Docs and Report a problem links, a plain Sign out, and the logo
  takes the owner to the dashboard. (#280)
- **Neutral brand colours everywhere.** The share card, the crash screen, the install manifest
  and the browser-bar tint come from the design tokens, the share card drops the old navy, and
  the bot dock's LED and links use the app's status, link and focus colours. (#256, #257,
  #307, #310, #311)
- **One save contract.** Theme Center, Replies and Commands keep their drafts and save through
  one shared hook, and an edit made during a save stays unsaved. (#298, #302)

#### Docs
- **Decision records for rendering, caching and client observability**, with the Workers CPU
  baseline in `docs/production-readiness.md`. (#273)
- **OBS 31+ recommended, and why the CSP keeps `'unsafe-inline'` for scripts.** (#283)
- **The docs hero and mocks use the design tokens** and show the focus tint and Active /
  Started labels like the real overlay. (#276, #288)

#### CI and observability
- **Per-route client JS budgets.** Verify adds up each page's first-load JavaScript and holds
  it about 3% over its measured size (the bot page's budget drops from 234 to 193 KiB once the
  widget skips the dock), and it fails when zod or the database schema reaches an overlay, the
  bot page or the landing. (#258, #317)
- **Worker checks follow Cloudflare's real limits.** The bundle check fails at the 64 MiB
  limit, the gzip ratchet drops from 2560 to 1600 KiB, and a new step profiles each Worker's
  startup and fails above 500 ms. (#259, #300)
- **React Compiler bailouts fail CI**, and the compiler is pinned to an exact version; no
  component is exempt any more. (#268, #301)
- **Crash reports from stuck overlays and the bot page**: at most one `client.crash` line per
  page every 10 minutes, with the page and the error's name only. (#295)
- **One home for shared values**: the alias cap and timer ranges, small helpers and the WCAG
  test helper, project links and the web origin, and the theme and React Query providers,
  each mounted only where used. (#285, #296, #313, #315)

### Added
- **Started tasks on the stream overlay.** Viewers now see the tasks someone started with
  `!start`: they sit right under that person's focus task with a small **Started** label in
  the username color (same size as the **Active** label, never under 14px). Only the focus
  row keeps its tint, so it still reads as the task being worked on right now. The label is
  contrast-checked on every preset, rows still wrap and fit whole as before, and there is no
  new style setting or request. The Theme Center preview, the landing scene and the docs
  mocks show one started task too.
- **Start, Make focus and Pause on the dashboard.** Task rows now show what is going: the
  task you focus on reads **Focus** (the old "Active" look) and a parked one reads
  **Started** (a quieter, half-lit chip). A waiting task has **Start**, a started one **Make
  focus** and **Pause**, the focus **Pause**. Start turns off once someone has 3 going, with
  "3 in progress — finish or pause one" as its tooltip. On a computer the buttons appear on
  hover, beside a new ⋯ menu per row; on a phone or touch tablet the ⋯ button (a 44px
  target) holds every action: Start, Make focus, Pause, Mark done and Remove. The timer's
  "Now" line adds your started tasks: "Now: <focus> · also: <started…>". No new requests or
  polling: each click is one request, then the usual task list refresh.
- **Who can add tasks.** A new picker in **Bot settings → Live controls** limits `!task` and
  `!next` to Everyone (the default, no change), Followers, Subscribers, or VIPs and mods; the
  streamer and mods always can, and each level also admits the ones above it. Subscriber and
  VIP standing comes from the chat badges the bot page already reads. Followers asks Twitch
  once per viewer as the bot (`moderator:read:followers`; the bot must be a mod), remembers a
  follow for 7 days and a "not following" for 10 minutes in a new `follower_check` table, and
  refuses the task when Twitch can't answer. Four new editable replies in a "Who can add
  tasks" group. A follower lookup happens only for a task-creating command from a viewer the
  level doesn't already admit with no fresh cache row: no new reads or calls for any other
  line. New migration `0025_task_access` (add-only: one table, one index, five defaulted
  `bot_config` columns).
- **`!start` and `!pause` in chat.** Viewers can now keep up to 3 tasks going: `!start 2`
  starts task #2 beside their focus (or makes it the focus when nothing is going), `!pause`
  pauses the focus (the next started task takes over) and `!pause 2` puts a started task
  back in line. `!check` and `!check @user` add `(+n more started)`. The six new replies
  (started, started as focus, too many going, nothing to start, paused, nothing to pause)
  are editable under **Bot settings → Replies** in a new "Starting & pausing" group, with
  new `{count}` and `{max}` placeholders. Both commands follow the Task command switch, can
  be aliased, and have `!dw help start` / `!dw help pause` lines. The cap is checked inside
  the guarded UPDATE, so racing messages can't pass it; a full hand is refused from the list
  already read, with no write, and `!start` / `!pause` reuse the task row they loaded (no
  second read). `!check` and `!check @user` read only the viewer's focus and started rows
  (at most 3) through two new partial indexes, never their queue or done history. New
  migrations `0022_start_pause_replies` (add-only: six defaulted `bot_config` columns) and
  `0023_in_progress_task_idx` (add-only: two partial indexes on `task`). An alias named `start` or `pause` saved earlier is now shadowed by
  the built-in command, and the alias editor flags it.
- **Started tasks (api groundwork for multiple active tasks).** Besides the one task you
  focus on, each person can now keep up to 2 tasks **started**: in progress but parked.
  Switching focus (`!focus`, or the dashboard's activate) parks the old focus as started
  when there is room, instead of sending it back to the queue. When a focus is finished,
  removed or paused, the oldest started task takes over before any waiting task. The api
  gains `task.start` and `task.pause` (the dashboard's Start and Pause use them), and lists show each
  person's tasks as focus, then started, then waiting. Started tasks count toward the chat
  limit of 20 open tasks. No migration and no new requests or reads on any poll.
- **Icon picker for the task bullet and tick.** The Theme Center's free-text "character"
  fields are now a row of icons (dot, circle, check, check in a circle or square, star,
  sparkles, arrow, chevron, paw print, heart, flame, lightning, none), drawn as crisp SVG in
  the bullet or tick color at the size you set. The choice is stored in the same column, so
  there is no migration; a glyph saved before reads back as its icon (✔ → check, • → dot), or
  as the default.
- **Live preview beside the timer.** On a wide screen, turning on an overlay's **Live
  preview** opens it as a column on the right of the Timer card, and the timer and its
  controls slide over to make room. The column names the overlay (it follows the Timer /
  Tasks tab) and has a close button. On narrower screens the preview stays under the URL as
  before. Still one preview at a time, and no new requests.
- **One bot page at a time, and "Bot connected" on the dashboard.** Only one open bot page
  (widget or dock) joins Twitch chat now. Any other copy stands by: its tab title says
  `DireWork bot · Standby`, and the dock says **The bot is running somewhere else** with a
  **Take over** button that moves the bot to it. A standby page takes over on its own once
  the running page closes; a page that closes or reloads hands the bot over at once. The
  dashboard's bot chip says **Bot connected** while a page runs the bot and **Bot offline**
  when none has checked in for 5 minutes. Cost: each open bot page checks in every 2 minutes
  (one Worker request and one D1 write: 30 an hour, at most 720 a day per page left open
  around the clock); a stale page's relays are refused from the token read the api already
  does, and the chip reads `user.me`; while a bot runs and the dashboard is visible, it
  re-checks `user.me` once when the lease would have run out (about one refetch per 5
  minutes, nothing while no bot runs or the tab is hidden). Resetting the bot URL frees the
  slot at once, so the new URL's page goes live right away. New migration
  `0021_bot_page_lease` (add-only).
- **"Now" beside the timer.** The timer controls show the task you're working on (your own
  active task, never a viewer's), so you can see what you're timing at a glance. It comes
  from the task list the dashboard already loads: no new requests.
- **Dashboard stats.** A strip under the greeting shows focus time, pomodoros and tasks done
  today (and how many of those came from chat), plus the days you streamed this week and your
  week streak. A 14-day focus chart sits under the timer digits, today's bar highlighted. A
  pomodoro counts when a work phase runs to its end, even with no page open; a skipped or
  stopped work phase still counts the minutes worked. Days follow your browser's time zone.
  Numbers are written only by writes the app already makes (no new polling, no writes on a
  poll that changes nothing) and load in the dashboard's existing single request. New
  migration `0020_daily_stats` (add-only); rows older than 400 days are pruned when a timer
  starts.
- **Wolf-pun greetings.** The dashboard greeting still follows the time of day, now from
  a pool of lines per part of the day ("Howl's it going, {name}?", "Werewolf hours",
  "Paws for a break?") mixed with plain ones. The line changes from day to day but holds
  steady on reload, and costs no requests.
- **Theme Center preview looks like your stream.** The preview is now a 16:9, 1920 × 1080
  stream canvas with the timer and task list at their real size and spot (timer top right
  at its configured size, task list down the left at 700 × 800), so you see what viewers
  see. Pick Timer or Tasks to outline that source, and use **Close-up** to zoom in on it
  and read small type. Play/Pause and the size readout moved to a toolbar under the
  canvas, so nothing covers the overlays. Still no requests: the preview runs in the page.
- **Local recovery drill.** `bun run recovery:check` exports and restores a synthetic
  database, verifies schema and application data, and runs in the shared CI gate.
  No production database or additional Cloudflare service is needed.
- **Pick how you run the bot.** The setup checklist's bot step and the **Run the bot** card
  now ask **How will you run the bot?**: **Widget** (an OBS browser source or a Moblin
  widget, invisible on stream) or **Dock / browser tab** (controls and status in an OBS
  custom browser dock or a pinned tab). You see one URL, labelled **Widget URL** or **Dock
  URL**, with that option's own steps, instead of two masked rows that looked the same. Your
  pick is remembered in this browser. **Open widget** / **Open dock** opens the one you
  picked, and Reset says plainly that it changes both URLs.
  Landing and setup docs now state the single-owner and free-tier requirements directly.
- **Viewer help that shows what to type.** `!help` now replies with a 3-step starter guide
  (add a task with `!task`, work along, finish with `!done`) instead of a list of command
  names. If you never edited your Help reply, it switches over on its own; your own wording
  is kept. New always-on `!dw help` posts the same guide even if you reworded `!help`, and
  `!dw help task` (or any command, or one of your aliases) explains one command in plain
  words with an example. `!dw commands` works like `!dwcommands`. If task commands are off,
  the guide says so instead of teaching commands that won't answer. Bot settings lists the
  `!dw` and `!dwhelp` commands in an **Always on** legend on the Task commands tab, which
  stays lit when you switch task commands off, and the Help reply is now labelled **Viewer
  starter guide**. Help costs no extra database reads.
- **Bot dock for OBS.** Open the bot page as `/bot/<token>?view=dock` in an OBS custom
  browser dock (Docks → Custom Browser Docks) for a narrow control panel styled like OBS's
  own dark theme: status light, muted state, the last error, recent commands, a
  **Reconnect** button, and command buttons: timer **Start** / **Pause** / **Resume** /
  **Skip** / **Reset**, **Mute bot** / **Unmute bot**, and **Clear done** (Reset and Clear
  done ask first). Each button sends the matching chat command (`!timer pause`, `!mute`,
  `!clear done`) as you, the broadcaster, through the bot's existing chat path: one request
  per click, the reply shows in the dock and is not posted to chat. It runs the same bot as
  the browser-source layout, with no polling. The **Set up streaming** checklist now
  hands out both URLs and explains the options (browser source, dock, pinned tab; tab the
  dock, don't close it; phone streamers keep it open on the OBS that receives the feed),
  and the Twitch setup docs gained a "Where to keep the bot page" section.
- **Set up streaming checklist.** The dashboard opens with four steps: connect the bot
  account, then add the bot page, the timer overlay and the tasks overlay to OBS. Each OBS
  step hands you its URL (Show / Copy) and an **I added it to OBS** button; DireWork never
  guesses whether OBS has the page, so **Mark as not added** takes it back. **Finish later**
  hides the card (remembered in this browser) and the **Setup** button beside the greeting
  brings it back. It adds no polling: each click is one save.
- **A friendlier empty task board.** With no tasks the board asks *What are you working on
  today?*, offers an **Add a task** button that jumps to the add field, and reminds you
  viewers add theirs with `!task`.
- **Uptime probe workflow** (`.github/workflows/uptime.yml`). Set the repository variables
  `UPTIME_API_URL` and `UPTIME_WEB_URL` and GitHub Actions requests the API's `/ready` and
  the web app's `/api/version` every 30 minutes — 96 Worker requests a day, up to 288 while both are down and
  every probe retries — opening one
  issue labelled `uptime` while the instance is unreachable and closing it once it
  recovers. A free fallback when you don't run an external monitor; see the deployment
  guide's Monitoring section.
- **Mute switch.** A mod's `!mute` (or the new **Muted** switch at the top of Dashboard → Bot)
  pauses the bot: it ignores every command and posts nothing until a mod sends `!unmute` or
  you flip the switch back. The tasks and timer on stream stay as they are. The bot page shows
  **Muted** while it is.
- **Viewer block list.** A mod's `!block @user` (or the new **Moderation** card on Dashboard →
  Bot) makes the bot silently ignore that viewer's commands and removes every task they added.
  `!unblock @user` restores their commands, not their tasks. The streamer can't be blocked.
- **Permission badges in the command reference.** Mod-only commands (`!clear`, `!timer`, and
  the new moderation commands) carry a **Mods** chip on the Bot settings page.
- Browser end-to-end tests now cover the first-run claim page, starting and stopping a
  Pomodoro (including the ticking timer overlay), resetting an overlay URL, and signing out.
- Accessibility (axe-core, WCAG 2.1 A/AA) and phone-sized (Pixel 7) tests for the home page,
  dashboard, Theme Center and Bot settings.
- Install DireWork on your phone: the dashboard can be added to your home screen (Chrome on
  Android: menu, **Install app**; Safari on iOS: **Share**, **Add to Home Screen**) and opens
  straight to the dashboard in its own window, with a proper app icon and a status bar that
  matches the theme. There is no offline mode.
- Touch polish: larger tap targets for buttons and inputs on touch screens, and the header,
  footer, save bar and toasts stay clear of the notch and home indicator. A task's Activate
  and Remove buttons are now always visible on touch tablets, where they were hidden behind a
  hover that could never happen.

### Changed
- **AAA link text on app and docs surfaces.** A slightly darker light-mode blue (`#004abb`)
  and lighter dark-mode blue (`#6bb0ff`) bring links to at least 7:1 on page, card, muted,
  and inline-code backgrounds. Primary button fills keep their existing colors.
- **Higher-contrast app palette (WCAG AAA where it keeps the look).** Body, muted and link
  text now clear 7:1 (AAA) on every surface in both themes: muted text is a touch lighter on
  dark (`#b3b3bc`) and darker on light (`#4f4f57`), links are `#68acff` on dark and a deeper
  `#004ebf` on light. Dark status chips (live, paused, accent, cornflower) are AAA too.
  White on the blue buttons, red, Twitch purple and the light status colors stay AA, each
  with more margin (light chips ≥ 5:1); a 7:1 version of those reads navy, maroon or muddy.
  Fixed along the way: the light primary button's hover state (4.4:1, now 4.8:1), the dark
  switch's off track (1.5:1, now 4.9:1), the light focus-chart bars (2.4:1, now 3.7:1) and the
  planned cycle dots, all now ≥ 3:1. `design-system/contrast.md` lists every pairing, its
  ratio and its level, and `tokens-contrast.test.ts` holds each one there.
- **Bans wait 5 minutes; timeouts keep tasks.** A timeout no longer removes the viewer's
  tasks. A ban removes them 5 minutes later from the open bot page, unless the viewer chats
  again first (they were unbanned) or a timeout replaces the ban; repeat bans of one viewer
  send one removal, and closing the bot page inside the window skips it.
- **Bot account scopes.** The bot OAuth flow now also asks for `moderator:read:followers`.
  Existing bots keep working; only Followers-only tasks need one reconnect, which Bot
  settings prompts for.
- **Every Theme Center size has a range.** Font sizes, the timer size, ring width and gap,
  paddings, margins, borders, radii, checkbox and bullet sizes, and the scroll speed and gap
  each accept a sensible range, and negative values are refused. The field says the range
  when a value is outside it, the arrow keys stop at its ends, and Save stays off until it
  is fixed. The server checks the same ranges. A value saved before is never rewritten; it
  reads back at the nearest end of its range (or as the default when its unit is no longer
  accepted), so saving a loaded theme always works.
- **Phase labels hold up to 16 characters** (and 48 bytes), so a label always fits inside
  the ring; the field counts from 13. The "Starting" default is now **Pack Gathering**
  ("Gathering the Pack" was 18 characters; instances that never changed it switch over on
  their own). Longer labels saved before show cut to 16 characters.
- **Command aliases** and the commands they point at are capped at 25 characters (a leading
  `!` doesn't count), with a counter near the end. A longer alias saved before is ignored.
- **Bot replies** may use each placeholder (`{user}`, `{task}`, …) at most 4 times. The field
  says so, and the placeholder's chip stops inserting at 4. Extra uses saved before are
  dropped when the reply is read.
- **The dashboard header no longer repeats the timer's status.** The "Ready" / "Focusing"
  chip beside the bot chip duplicated the phase chip on the Timer card's heading, so the
  header now holds only the Setup button (once the checklist is folded away) and the bot
  chip. No change to requests: the Timer card's poll was the one both chips read.
- **One place for your OBS sources.** The timer and tasks overlay URLs now sit together under
  the timer controls in **OBS sources**, with a **Timer** and a **Tasks** tab. Each tab keeps
  Show / Copy / Reset, the recommended source size (300 × 300, 700 × 800) and the Live
  preview. The task board gets the full width of the page.
- **Simpler panel headings.** The timer console and the task board each have one heading
  line: **Timer** with its phase chip beside it, and **Tasks** with its open / done counts.
- **Easier-to-scan Theme Center style editors.** Every control now sits right beside its
  label in one fixed-width column instead of at the far edge of the editor, and on a wide
  screen the groups (Panel, Progress ring, Header…) flow into two columns under clearer
  headings. A color is one field again: the swatch and its hex code share a single box.
  Lengths show their value once ("20px", no separate unit label), left-aligned, and the
  Up/Down arrow keys nudge a single length by 1 (Shift: 10). A few fields gained a short
  line saying what they change (the ring gap, multi-value padding, the outline). Font
  pickers show the chosen font in itself. Same values, validation and Reset section as before.
- **The bot page is now an invisible widget.** `/bot/<token>` runs the bot exactly as before
  (same requests) but draws nothing: a transparent page you can put on any OBS or Moblin
  scene, at any size, even on the canvas, so the bot also runs from a phone that streams with
  Moblin. Its browser tab title shows the state (`DireWork bot · Connected`, `· Muted`,
  `· Action needed`). Errors that need you, like a reset URL or an expired bot login, never
  show on stream; the dock (`?view=dock`) and **Dashboard → Bot** show them. The dock is
  also the page to pin in a browser tab now, and it stays a narrow column on a wide screen.
  **Behaviour change:** an OBS browser source that points at the default bot page URL keeps
  the bot running but no longer shows the status panel; use the dock URL if you want to see it.
- **Bot settings loads in one go too, and a slow part no longer holds up the rest.** A
  normal load of any Bot settings page now paints finished about 100ms in, instead of a
  skeleton that swapped to the real page around 370ms. If your settings or your account are
  slow to arrive, only the cards that need them keep a placeholder the size of the finished
  card (on Overview, the live controls wait only for your settings; Commands and Moderation
  never wait for your account), and each fills in on its own. Still one request to the API
  per load, switching between Overview, Commands, Replies and Moderation still costs none,
  and no new polling.
- **The dashboard loads in one go, and a slow part no longer holds up the rest.** A normal
  load now paints the finished dashboard about 100ms in, instead of a full-page skeleton that
  swapped to the real page around 350ms. If one part's data is slow (the task list, the
  timer, your account), the rest of the page shows right away and only that part keeps a
  placeholder the exact size of the finished section, filling in on its own when its data
  arrives. Before, one slow part kept the whole page a skeleton until the slowest finished.
  It is still one request to the API per load, with no new polling.
- **Bot settings in sections.** `/dashboard/bot` is now three pages under one heading with a
  sticky link bar: **Overview** (live controls: mute with its status, Task and Timer commands
  on/off, how many viewers are blocked with a **Manage** link; how to run the bot, with its
  secret page URL; the bot account, first while none is connected), **Commands** (the command
  groups, replies and aliases) and **Moderation** (block a viewer, the block list with
  "n of 200" and a filter once it passes 8 names, and the mod chat commands). Each is its own
  URL, so Back and bookmarks work; the "Jump to Moderation" link is gone. The Task and Timer
  commands switches now save the moment you flip them, like Mute. Leaving a page with unsaved
  edits asks first. Switching pages costs no API requests: the session check and data load run
  once when you enter Bot settings.
- **Bot settings: Replies get their own page, Commands become a table.** **Replies** holds
  what the bot says, with a Task / Timer switcher; each reply group names the commands that
  send it (Adding `!task`, Completing `!done !next !check` …), and the filter finds replies by
  command too. **Commands** now lists every command per group in a table (command, usage,
  Everyone or Mods, and its aliases, which update as you type them), each group with its
  on/off switch, the always-on `!dw` help commands in their own table, and the alias editor.
  Replies and aliases save separately ("Replies saved", "Aliases saved"). On a phone the Save
  bar stacks Reset and Save under the status so neither gets squeezed.
- **Save part of the bot settings.** `config.updateBotSettings` accepts any subset of the two
  command switches, the Task replies, the Timer replies and the aliases (at least one), and
  leaves the rest alone. A full payload still works.
- **A standard dark mode with blue accents.** The dashboard, Theme Center, bot settings, setup
  page and docs site drop the midnight-navy look for neutral near-black surfaces (no color
  cast), gray secondary text and one standard blue accent: blue buttons with white labels, a
  lighter blue for links, icons, active tabs and the focus ring. Light mode uses the same blue
  on a clean white/gray base. Amber (paused), emerald (live) and red (destructive) are retuned
  for the new base, and every text color clears WCAG AA (4.5:1) on the surfaces it sits on.
  Your OBS overlays and their theme presets are unchanged.
- **A clearer Theme Center, with the preview always in reach.** The page reads as two steps,
  **1 · Start from a preset** and **2 · Customize**, and the subtitle says nothing reaches OBS
  until you save. On a phone or tablet the preview now sits above the editors as a bar that
  stays pinned under the header: it shows whether you have unsaved changes, and **Show** opens
  a compact live canvas that stays in view while you scroll and edit. On a desktop the
  preview rail no longer slides under the Save bar. The preview's Timer/Tasks, backdrop and
  Play buttons are 44px tall on touch screens.
- **A tidier account menu.** The avatar dropdown now holds just Sign out. Dashboard, Theme Center and
  Bot stay in the header nav, so the menu no longer repeats them.
- **One bot status on the dashboard.** The bottom bot strip is gone. The "Bot ready" chip next to the
  timer status is the only bot status now, and clicking it opens Bot settings.
- **No more preview URLs.** Both workers deploy with Cloudflare's version and preview URLs turned off.
  The production workers.dev addresses stay on, because OBS, the bot page and the web proxy use them.
- **Bot settings: shorter command tabs.** Each group of reply messages (Adding, Completing…)
  starts collapsed, so the Task commands tab no longer runs thousands of pixels; a group opens
  itself while it holds an unsaved edit or a message the save would reject. A **Jump to
  Moderation** link sits under the page title, and on wide screens the command reference stays
  in view beside the replies.
- **Switched-off command groups keep their replies editable.** Turning Task or Timer commands
  off used to lock their reply fields; they now stay editable (dimmed), and the note explains
  they take effect once the group is back on.
- **Unblock is a plain "Unblock" button** instead of a red trash icon (it's low risk, so it
  still doesn't ask first).
- **OBS overlays check for changes every 5 seconds instead of every 3.** That is 40% fewer
  overlay requests (about 1.4k an hour for both overlays, down from 2.4k), leaving more of
  the free plan's daily budget. The countdown and ring still tick smoothly on their own;
  only a change such as starting, pausing or adding a task can take up to 2 seconds longer
  to appear.
- **Dashboard layout.** The timer console puts the clock on the left and the controls on
  the right: **Start**, **Skip** and **Stop**, then **Edit session settings**, which stays
  folded and shows the saved session at a glance (`FOCUS 25m · BREAK 5m · LONG 15m ·
  EVERY 4`), then the timer overlay's URL with its **Live preview** toggle. The task board
  takes two thirds of its panel with the tasks overlay's URL and preview beside it. Long
  tasks wrap to two lines, rows are easier to tap, and each author's group folds from its
  header. **Clear done** and **Clear all** moved into the board's options menu (each still
  asks first), and the bot's status shows once, on the bot strip. No new requests.
- **The claim page leads with the claim.** `/setup` now reads "Claim your DireWork
  instance", says in two sentences that the first Twitch sign-in becomes the owner and how
  to recover if someone else gets there first, and shows the Claim with Twitch button, an
  example of the timer and task overlays, and the three steps that come after the claim
  (connect the bot account, add the overlays to OBS, viewers join from chat). A failed
  sign-in shows the same notice as the home page, and the header's own Sign in button steps
  aside on this page. The page is server-rendered and makes no API calls.
- **Theme Center gallery and sections.** Presets are a grid instead of a sideways-scrolling row
  (arrow keys move between them, Up/Down by row). The editor's tabs are **Timer style**,
  **Task style** and **Phase labels**, each with a dot while it holds unsaved edits. Style tabs
  are split into **Colors**, **Typography**, **Layout** and **Opacity** (Colors open first),
  grouped by the part of the overlay they change. A section's menu has **Reset section**, and
  the page menu has **Reset theme to Default**; both confirm and only change the draft until
  you save.
- **Theme Center preview.** The preview now shows one overlay at a time (**Timer** or
  **Tasks**), adds a **Bright** backdrop (a sunny camera feed) to dark, light and checkerboard,
  draws the task list at the 700 × 800 source size scaled to fit, and uses the same demo session
  as the landing page and docs. A chip says whether you are **previewing unsaved changes** or
  the preview **matches the saved theme**, and the save bar says unsaved edits are **not on
  stream yet** and that saving updates both OBS overlays. On wide screens the preview is a
  fixed-width column that stays in view while you scroll the editor.
- Docs: every web component now has one spec in `design-system/components/` (purpose,
  anatomy, props, states, accessibility, do and don't), with a page-to-components map in
  its README and the index on the Design System docs page. The timer and task overlay
  specs match the refreshed renderers, and the stale `dw-*` Button, Card and Pill specs
  are gone (listed under Legacy on the docs page). A unit test fails when a component has
  no spec, a spec points at a missing file, or an overlay default drifts from its spec.
- Docs: an architecture decision record (`docs/decisions/0001-cloudflare-services.md`)
  weighs KV, Durable Objects, Queues, Cron Triggers and other Cloudflare services against
  the Free-plan limits. Nothing changes today; a server-hosted bot on a Durable Object is
  the one experiment it recommends.
- **Builds no longer download fonts.** The dashboard and docs site now load Montserrat and
  IBM Plex Sans/Mono from self-hosted files (`packages/fonts`, about 104 KiB) instead of
  fetching them from Google Fonts at build time, so a build can't fail because Google was
  unreachable from the runner. The faces and weights you see are unchanged.
- **Token sweep (no visual change).** The web app's arbitrary type, tracking, z-index, width
  and gray-palette classes now use design tokens (new: `tracking-eyebrow`/`marquee`,
  `rounded-xs`, the `console-*` bot-console colors), and `token-bypass.test.ts` keeps it so.
- **The home page is now a viewer landing.** Only people who don't own your DireWork see `/`
  (you go straight to the dashboard), so it now explains what they're looking at: a still of a
  co-working stream (timer, task list, chat), the `!task` / `!today` / `!done` commands, and
  links to deploy their own copy. "Sign in with Twitch" stays as a small owner-only button, and
  the header no longer shows a second one there. Someone refused because the instance is
  already claimed now gets a link to the deploy guide. The page is server-rendered and makes
  no API requests. Its docs links follow your `DOCS_URL`, which the web worker now receives
  too.
- **One tagline everywhere:** "A focus timer for your Twitch stream." The docs home page,
  the web app's link previews and both share cards now use the same words, and both share
  cards are navy and cerulean with the same example timer (18:24, Cycle 2 / 4).
- The docs home page mocks (stream scene, task list, timer and chat preview) now show one
  example session, and the chat preview's bot replies are the bot's real default replies.
- Test coverage floors now sit about five points under the measured coverage in every
  package (api, server, web, infra, and db, which gained tests for its default replies and
  the provisioning helper). Untested code now drops the number past the floor and fails
  CI instead of slipping under a bar set forty points too low.
- CI no longer re-verifies `main` on push: a push there is a merge, and the deploy
  workflow runs the same verification itself, so each merge runs the pipeline twice
  instead of three times.
- The historical planning documents (migration plan, pre-migration audit, marketing
  review, logo prompt) moved from the repository root to `docs/history/`.
- The inline `!dwhelp` command list (shown when no docs URL is configured) now includes
  `!block`, `!unblock`, `!mute` and `!unmute`.
- `mute`, `unmute`, `block` and `unblock` are now built-in command names, so they can't be
  used as alias names.
- Overlay presets refreshed: thicker ring, larger countdown and task text, fewer outlines, no
  pulsing glow; instances that never customized a style value pick the new defaults up
  automatically. The active task is now a soft tint with an "Active" label, and a list with
  scrolling off shows "+N more" when tasks are cut off.
- The landing page and dashboard preload their heading font, and only the overlay pages and
  the Theme Center load the overlay font stylesheet, so each page downloads only the type it
  shows. The public pages (`/`, `/setup`) show a loading skeleton the moment you navigate to
  them.
- Account menu trimmed (no duplicate avatar header); menu items highlight with a fill
  instead of a boxed outline; active task rows lose the coloured edge bar; mobile nav
  closes on Escape and navigation.
- Subtler, consistent motion across menus, dialogs, task rows and status chips (CSS only,
  honours reduced-motion).
- Docs site dependencies: fumadocs-ui and fumadocs-core 16.5.1 → 16.17.7 and fumadocs-mdx
  14.2.6 → 15.4.9, moved in one step so the docs keep a single fumadocs-core. Docs search now
  runs on ZBSearch (fumadocs-core's successor to Orama) and still searches a static index in
  your browser. The docs app drops its own `@orama/orama` and shares the web app's
  lucide-react 1.x pin, and Dependabot now bumps the fumadocs packages together.

### Fixed
- **`bun run dev` no longer fails with "Cannot deserialize secret without password"** (#225).
  Local dev now encrypts its saved state with a fixed local password when `ALCHEMY_PASSWORD`
  is unset; deploys still require the real one. Troubleshooting covers clearing
  `packages/infra/.alchemy` after changing the password.
- **`bun run dev` no longer crashes with a miniflare `ERR_VALIDATION` on the rate limiters.**
  Alchemy 0.94 leaves out the `namespace_id` the local emulator requires, so local dev now
  runs without the four rate-limit bindings (the limiter fails open, as designed); deploys
  still attach all four.
- **Destructive menu items look intentional and pass contrast.** Sign out, Clear done,
  Clear all and Remove stay red in every state: highlighting one (hover or arrow keys) shows a
  light red tint with a deeper (light theme) or brighter (dark theme) red label, at least
  4.5:1 in both themes (the dark highlight measured 4.25:1 before), and keyboard focus draws
  a red ring instead of a blue one on a red row. Destructive buttons (Disconnect, the confirm
  dialogs' red action) keep their label readable on hover and show a full red focus border.
  The red icon buttons (Reset for the overlay and bot URLs, alias delete,
  task Remove, timer Stop) get the same red keyboard focus. New token: `destructive-strong`.
- **Tab panels show keyboard focus.** The Theme Center editors and the dashboard's OBS
  source tabs are Tab stops; they now draw a blue focus outline instead of nothing.
- **Accessibility tests cover both themes, phones and open menus.** The axe suite now scans
  every page in dark and light, at desktop and phone width, the overlays and bot pages, and
  open menus, dialogs and the live preview, against WCAG 2.2 AA too (target size); it also
  checks every Tab stop shows focus and that reduced motion stops all animation.
- **Docs site accessibility.** The docs and landing page now pass axe (WCAG 2.0/2.1/2.2 A
  and AA plus best practices) in both themes at desktop and phone width. Each docs page has
  one `main` landmark (Fumadocs now renders its own), the table of contents is a named
  navigation landmark (so its mobile header no longer counts as a second banner), every
  code block's scroll area is named after the block, the deployment checklists' checkboxes
  are labelled with their item text, and the GitHub link's name starts with its visible
  "Open source". Code is highlighted with GitHub's high-contrast themes: dark-mode comments
  were 3.6:1 and now clear 7:1. A new e2e spec, `85-docs-a11y`, scans the built docs in CI.
- **Overlay preset readability.** The presets are now contrast-checked with their
  translucent panels over both a black and a white stream, and nudged to pass: username
  colors are lighter on dark presets and darker on light ones (Default `#7f9cff` →
  `#a8bcff`, Ocean Depths `#40dcc8`, Liquid Glass Dark `#a0cdff` with slightly more opaque
  panels, Cozy Cottage `#6e4800` with text `#4a3015`, Minimal Light `#3f37c9`, Twitch
  Purple `#c7a2ff`). Task text, the header, the timer digits and the "Started" label meet
  AAA (7:1); the username, "Active" label, counters and done text meet AA. Liquid Glass
  Dark's "Active" label had dropped to 4.1:1 over a bright scene.
- **Bot dock contrast.** The dock's muted grey (`#969696` → `#ababab`) and error red
  (`#e85e75` → `#f48a9b`) now clear 4.5:1 on every OBS surface they sit on (error lines in
  Recent commands were 4.3:1); a test holds every dock text pair to AA and the focus ring
  to 3:1.
- **Security hardening.**
  - **A limit of 200 open tasks for the whole list.** Every way a task is added (the
    dashboard, `!task`, `!next`, and undoing a removal) checks it inside the database
    write, so a flood of viewers can't grow the list without end, and two adds at once
    can't go past it. In chat a full list gets the usual "task limit reached" reply; `!next`
    keeps your current task instead of finishing it. The 20-per-viewer chat limit is
    unchanged. The overlay and dashboard read at most 200 open tasks per poll.
  - **The bot page slows down a viewer who spams commands.** More than 6 DireWork commands
    from one viewer in 30 seconds are dropped in the bot page itself, before they cost a
    request; the bot console logs it once. The broadcaster and mods are never slowed.
  - **Hidden and reversing characters are removed** from task text, display names and
    phase labels: right-to-left overrides and isolates (which can make a task read
    backwards), zero-width characters (emoji sequences like 👩‍💻 keep theirs), and control
    characters. Text that was only such characters counts as empty. Display names are
    capped at 25 characters, like Twitch's own.
  - **Batched API requests are rate limited by their strictest part**, so adding an
    overlay or bot call to a request no longer moves it into a more generous limit.
  - **Faster refusal of oversized style values**: colors, sizes and font names over their
    length cap are refused before the pattern check, and the color pattern no longer slows
    down on long unfinished input.
  - **Undo checks the task's author** the way chat does (a Twitch id and login, or the
    owner's own dashboard identity) and caps the name at 25 characters.
  - **Abandoned sign-in records are cleaned up** at the next sign-in, beside expired
    sessions. Migration `0024_verification_expires_idx` adds the index that keeps it cheap.
- **Task rows are readable on a phone.** On a narrow screen the **Active** chip and the row
  buttons sit on their own line under the task, so the text gets the row's full width
  instead of a sliver. Long tasks now show in full instead of stopping after two lines, long
  links break instead of squeezing the row, and right-to-left tasks read the right way.
- **Long timers read as hours.** A phase of an hour or more shows `1:30:00` instead of
  `90:00`, and a 24-hour focus shows `24:00:00` instead of `1440:00`, on the dashboard, the
  timer overlay and the Theme Center preview. The dashboard clock also shrinks to fit a
  320px phone instead of running off the card.
- **Long phase labels fit the Timer card.** A long custom phase label ends in "…" (hover it
  for the full text) instead of running off the card on a phone.
- **Mute and Reconnect stay in reach in a short bot dock.** In a small OBS dock (about
  400×200, or 240 wide) **Mute bot** / **Unmute bot** and **Reconnect** are pinned under the
  dock's title bar, so you never scroll to find them.
- **Long tasks wrap on the tasks overlay.** A link or a word with no spaces now breaks onto
  the next line instead of running off the row cut mid-letter, and long task text wraps up to
  **Lines per task** lines, then ends in "…". There is still no new length cap. Lines per
  task now defaults to 4 and goes from 1 to 6 (it was 2, up to 100): an untouched setting
  moves to 4 on its own, and a saved value above 6 shows as 6. Arabic and Hebrew tasks and
  names lay out right to left. When scrolling is off and the list is full, only whole rows
  show: no half-cut row and no author name left above "+N more" without a task under it.
  "Zalgo" text (letters buried under stacks of accent marks) keeps at most two marks per
  letter, both when a task or name is saved (chat and dashboard) and when the overlay draws
  older tasks. The **Active** label is never smaller than 14px. No new requests or polling:
  the list measures itself once per update, not every frame.
- **The dashboard arrives complete.** Opening the dashboard (or Bot settings) no longer
  paints grey placeholders that fill in a moment later on a normal load. The page now waits
  up to 0.8s for its data and arrives finished in one step; placeholders only show when the
  server is genuinely slow. No extra requests.
- **Red buttons are easier to read in dark mode.** Buttons like **Disconnect** on the Bot
  account card measured 4.44:1, just under the 4.5:1 minimum; their red background is subtler now.
- **The Theme Center opens finished.** Opening or reloading the page painted a loading
  skeleton first and swapped in the real page about 300ms later, even though the data was
  already there; the page then faded in on top of that. It now arrives complete in the first
  paint, with no fade. Clicking over from the dashboard still shows a placeholder at once,
  and that placeholder now has the page's real shape, so nothing jumps when it fills in.
- **`!done #2` finishes task #2.** `!today` shows task numbers as `#2`, but typing them back
  that way made `!done` complete your current task instead, with a cheerful reply.
  `!done`, `!edit`, `!remove` and `!focus` now accept `#2` as well as `2`, and `!done`
  followed by anything that isn't a number replies with how to use it instead of finishing
  the wrong task.
- **`!timer` says why nothing happened.** Pausing a paused timer, resuming a running one, or
  asking for the ETA while paused all used to answer "The timer isn't running", and a
  pause or skip that lost a race with another action answered "Done." anyway. The bot now
  says the timer is already paused or already running, reports the frozen time left while
  paused, and says when the timer changed underneath a command.
- **`!check @user` and `!clear @user` read the name the way `!block` does.** A trailing `?` or
  `,` no longer breaks the lookup, `!check viewer` without the `@` checks that viewer instead
  of showing your own task, a name that can't be a Twitch login gets a usage hint, and
  `!clear @user` says so when that viewer had no tasks.
- `!task` and `!next` read the streamer's account once per chat line instead of twice.
- **Toasts no longer cover the Save bar.** While a page has unsaved changes, notifications
  rise above the Save bar instead of sitting on its Reset and Save buttons, on every page
  with one and on phones too.
- **Bigger touch targets on phones and tablets.** Tabs, switches, collapsible section headers
  and the `{user}`-style insert chips are now at least 44px tall on touch screens, like
  buttons and inputs already were.
- **Bot settings: clearer validation.** An alias row whose alias and command are both wrong
  now marks both fields with their own message, instead of only the first problem. The Save
  bar names the reply at fault (*'Task added' is over the 300-byte chat limit* instead of
  *task › task added: Message must be at most 300 bytes*), and clicking it takes you to that
  field, clearing a message filter that hides it.
- Pressing Enter in the **Block viewer** field now opens the block confirmation, like the
  button does.
- The command reference's usage lines on Bot settings were below the AA contrast minimum
  (4.37:1); they now use the regular muted text colour, and the accessibility check no longer
  skips colour contrast on that page.
- **Shared Chat partners no longer control your bot.** During a Twitch Shared Chat session,
  a partner channel's viewers could add tasks to your list with `!task`, both bots answered
  every command, and a ban in the partner channel removed that viewer's tasks from yours.
  The bot page now ignores chat and bans that come from a partner channel.
- **Commands sent with Twitch's Reply button work.** Replying to the bot with `!done` sends
  `@yourbot !done`, which the bot used to ignore. It now drops that leading mention.
- **The Bot page no longer says the bot is live when it can't be.** With no bot account the
  mute bar showed a green **Live** chip and "The bot answers chat commands"; it now says
  **Off** and *Connect a bot account first*. With an account it says **Unmuted** rather than
  **Live**, since the bot runs only while its bot page is open. The switch still works without
  an account, so you can mute before connecting, and it is now labelled **Mute bot** (the chip
  carries the state). On a phone the bar puts the chip and switch on one row with the sentence
  under them.
- The Bot console card's **Ready** chip only meant the bot page URL exists, not that the page
  is open anywhere. It now reads **URL ready**, and the card says the bot runs only while that
  page is open in OBS or a browser tab.
- **The bot page shows chat errors in its header.** When Twitch refuses the bot's replies
  (banned, timed out, slow mode, followers-only…) the reason used to appear only in the
  activity log, which a 400×200 OBS source never shows, while the header kept a green
  **Connected**. The LED now turns amber, the header reads **Chat error** and the reason sits
  under it, until a later reply goes through. DireWork dropping commands shows there too, until
  commands flow again, and a reconnect never clears either one. A failed hourly login refresh
  stays up until a later refresh succeeds, not just until the next reply. The **Seen** counter is now
  **Chat lines**, and "Dashboard → Bot" on the bot page is a link that opens a new tab, so a
  bot running in a pinned tab stays up.
- **Theme Center and Bot settings open on your saved values.** Both editors used to render
  the stock defaults first and swap in the saved theme or messages a moment after the page
  loaded (the server HTML carried the defaults too). They now start from the saved values,
  so nothing flickers on load and an edit made right away can no longer be mangled by the
  swap.
- **Deploys behind Cloudflare Access end green again.** With Access in front of `/rpc/*`,
  the post-deploy smoke check followed the redirect to Access's login page, saw `200` and
  failed every deploy. The `/rpc/user.me` probe no longer follows redirects and passes on
  either a `401` from the proxy or a redirect to an `https://*.cloudflareaccess.com` login
  page, naming which in its output; a `200`, a `5xx` or a redirect anywhere else still
  fails. The home probe likewise accepts an unclaimed instance's `/` → `/setup` redirect
  when Access fronts `/setup`. Keep `/`, `/api/*`, `/bot/*` and `/overlay/*` outside
  Access.
- The Theme Center preview's **Dark** and **Light** backdrops showed the panel color instead:
  the class merge dropped them. They now paint the simulated scene.
- On a phone the Theme Center was wider than the screen (the preset row stretched the page),
  so it scrolled sideways. It now fits.
- Small labels on the docs home page were 10–11px; they are now at least 12px. Headings
  there no longer ask for font weights the page never loads.
- The dashboard, Theme Center and Bot pages no longer throw away their server render when your
  OS colour scheme differs from the app theme. The page was being drawn a second time in the
  browser, briefly showing every control twice.
- The timer overlay's text no longer runs into the progress ring or past the panel's edge. A
  long phase label (the default "Gathering the Pack" did) wrapped onto two lines and spilled
  over the ring, and with a circle ring even "On the Hunt" touched it. Each line (label,
  countdown, cycle) now shrinks just enough to sit inside the ring, for any font, label,
  size or ring shape; it never grows past the size you set, and a label too long even at
  half size ends in "…". The default text is also smaller (label 20px, countdown 64px,
  cycle 18px, was 24/76/20), so `25:00` keeps a clear margin to the ring. If you never
  changed the font sizes, you get the new ones automatically; sizes you set yourself stay.
### Upgrade notes
- Database migration `0019_bot_mute_blocklist` applies automatically on the next deploy. It
  only adds two columns to `bot_config` (`muted`, `blocked_viewers`), so rolling the workers
  back stays safe.
- After updating, reload the bot page (or refresh its OBS browser source) so it shows the
  **Muted** status and relays the new commands.

### Fixed
- A hard reload in dark mode no longer flashes white: the saved theme is now applied in the
  page `<head>` before anything paints, the page canvas itself takes the theme colour, and
  the header's light/dark switch shows the right position from the first frame.
- The dashboard, Theme Center and Bot settings now arrive with their data: the server fetches
  your session, timer, tasks and settings in one batched call and streams the finished page —
  no skeleton hand-off, no idle "Ready 25:00" flash, navigation present on first paint. A
  dashboard load makes 2 API requests instead of 7.

## [2.0.0] - 2026-10-20

Why 2.0.0: deploying this release needs a new required secret (`PROXY_SECRET`) and moves the
deploy job into a `production` GitHub environment, so every fork's deploy setup changes. Nothing
changes for viewers, and your tasks, settings and bot connection carry over.

### Upgrade notes
- **New required GitHub secret `PROXY_SECRET`** (min 32 characters,
  `openssl rand -base64 32`). Add it **before** syncing your fork — the deploy fails
  validation without it. It lets the API rate limiter tell browsers apart behind the web
  worker's proxy.
- **Recommended: move your deploy secrets into a `production` environment.** The deploy
  job now runs in the GitHub environment `production`. Create it under **Settings →
  Environments**, add the seven deploy secrets there, then delete the repository-level
  copies so no other workflow can read them. Nothing breaks if you wait: until you move
  them, the deploy keeps reading the repository secrets.
- Database migrations `0012`–`0017` apply automatically on the next deploy. `0012`–`0016` only
  add tables, columns and indexes, plus a one-time scrub of data DireWork no longer keeps (see
  Security). `0017` drops one index, `task_status_idx`, which `0015`'s `task_status_completed_idx`
  already covers; no shipped build relies on it, so rolling the workers back after this deploy
  stays safe.
- After updating, reload the bot page (or refresh its OBS browser source) so it runs the
  new bot code.

### Security
- **Resetting the bot page URL now also kills the Twitch chat login that page was
  given**, so a leaked bot link stops working in chat too, not just on DireWork. The bot
  keeps running with a freshly issued login once you open the new URL. If Twitch can't be
  reached, the reset still goes through and the dashboard tells you the old chat login
  couldn't be confirmed dead (it expires on its own within a few hours).
- Cloudflare **invocation logs are turned off** on both workers. They stored every
  request's full URL, and bot and overlay links carry their secret token in the URL.
  DireWork's own redacted logs and error metrics are still collected.
- DireWork stores less about you: owner sign-in asks Twitch only for your identity (no
  email), your own Twitch login tokens are never saved, and sessions no longer record your
  IP address or browser. Data saved by earlier versions is scrubbed on deploy.
- Anyone else who tries to sign in to a claimed instance gets a clear "already belongs to a
  different Twitch account" message, and the deployment guide explains how to recover an
  instance someone else claimed first.
- Hardened the API: dashboard changes must be sent as JSON (blocks cross-site form
  posts), batched requests are capped, the local development login needs a per-run secret,
  and every call to Twitch has a timeout.
- New CodeQL security scanning and a daily dependency audit; patched vulnerable
  dependencies, including Next.js.

### Changed
- **Deploys are guarded harder.** A deploy runs only from `main` (a manual run from any
  other branch is refused before it starts); both Worker bundles must fit a 2560 KiB
  compressed budget before anything ships (the free plan rejects a Worker over 3 MiB, and
  only after the database migrations have run); and the post-deploy check now also confirms
  the rate-limit bindings attached (`/ready` reports `limits`), that the home page renders,
  and that the dashboard's API proxy answers. The browser test suite gates every pull
  request and app deploy (docs publishes skip it) with the browser download cached between
  runs, and a manual deploy can skip it with `skip_e2e` for a hotfix.
- **Bot settings page redesigned.** The bot console and bot account cards sit side by side,
  with a numbered "How to run it in OBS" guide. Each command tab shows a compact command
  legend next to the reply editor; every reply has a live preview with sample values, a
  "Reset to default" once you have changed it, and variable chips that explain themselves
  on hover.
- **Default bot replies reworded** in plain language ("Nice work, {user}. \"{task}\" is done." instead of "Alpha work! You finished \"{task}\" {user}!"), and the default `!help` reply now lists `!focus`, `!check`, `!today` and `!next`. If you never edited a reply, your bot picks the new wording up on its own, including instances set up before 1.1 that still had the original 2025 text. Replies you customized are untouched.
- `!today` shows each task's number (`Now: #2 … · Next: #1 …`), the number `!done`, `!edit`, `!remove` and `!focus` take.
- The footer shows the deployed commit hash on its own, without a version number. Every deploy is one commit, so the hash is the version that matters.
- **The product name is spelled "DireWork" everywhere** in the dashboard, overlays and docs.
- **An overlay with an old or reset URL now shows nothing** instead of a fake 00:00 timer or
  "No tasks yet", so a stale OBS source can never put placeholder junk on stream. Copy the
  current URL from the dashboard to bring it back.
- **"Username color" is now "Fallback username color"**, with a hint: it only applies to
  viewers who have no Twitch chat color.
- **Theme presets meet text contrast guidelines (4.5:1)** for done tasks, usernames and the
  Cozy Cottage header. Done rows no longer fade to 60% opacity, so the done color you pick is
  the color viewers see.
- **The bot page only forwards real DireWork commands.** Lines whose first word isn't a
  DireWork command or one of your aliases — like other bots' `!lurk` or `!so` — never leave
  the page, saving a Cloudflare request each. An open bot page picks up new aliases within
  an hour; reload it to use them right away.
- Completed tasks are deleted automatically 24 hours after they're marked done, and the
  task overlay and dashboard read at most the 50 most recent done tasks per poll (the
  `done/total` counters, including each viewer's, still count every done task) — keeps D1
  reads within the free tier.
- The dashboard stops polling while its tab is hidden and slows down after two minutes
  without input, so an idle dashboard no longer eats into the daily request budget.
- The API rate limiter keys signed-in traffic by session and proxied traffic by the
  browser's real IP, so other visitors can no longer exhaust the owner's buckets.
- Deploys no longer fail on a newly published dependency advisory; they show a warning.
  Pull requests still fail on high-severity advisories.
- Every deploy ends with a smoke check (the API must reach the database and the web app
  must serve the new version), so a broken deploy shows red instead of green.
- Clearer error messages: bot connection failures, rejected settings fields and lost API
  connections each get specific, readable copy, and editors never open over default values
  when loading failed.
- Accessibility fixes for keyboard focus and color contrast across the dashboard.
- Contributor docs: `AGENTS.md` now has a Code Review Rules checklist (free-tier cost
  budget and invariants) used for every pull request review.
- Design tokens: `design-system/tokens.json` now generates the color, radius, type and
  motion CSS for both the app and the docs site (`bun run tokens`), so the two can no
  longer drift apart. No visual change.

### Added
- Dashboard setup checklist groundwork: DireWork now remembers which setup steps you have
  confirmed by hand (bot page added to OBS, timer overlay added, task overlay added).
  Migration `0018` adds three flags to `instance_config`; the API returns them with
  `user.me` and `user.confirmSetupStep` saves one per click. The checklist itself in the
  dashboard comes in a later update.
- Browser end-to-end tests in CI (`packages/e2e`, Playwright): both workers run in local workerd over a fresh database, the suite signs in through the development bypass, and it exercises the dashboard, task list and overlay, Theme Center and Bot settings before anything can deploy.
- Dashboard pages show their loading skeleton the instant you click a nav link, instead of
  the previous page sitting still until the new one arrives. The clicked nav icon pulses
  while the page loads, and skeletons sweep a soft highlight instead of pulsing.
- **`!today` chat command.** A viewer gets their plan in one line: the task they're on
  now, the next two, and how many more are queued. It can be aliased like any other
  command (reload the bot page after updating so it relays `!today`).
- **Undo for removing a task.** Removing a task is still one click; a "Task removed" toast
  offers Undo for a few seconds and puts it back exactly where it was.
- **Rolling back** section in the deployment guide: how to roll each worker back from the
  Cloudflare dashboard, `wrangler rollback`, or a re-run of an earlier GitHub deploy, and
  why the database itself should not be rolled back.
- Deployment guide sections on monitoring (point uptime checks at `/ready`, which tests
  the database), updating your instance, and recovering an instance someone else claimed.

### Fixed
- `!remove` and `!focus` without a number used to answer with one shared line that named both commands and sent viewers to `!check` for their numbers, which `!check` never shows. Each now explains its own usage and points at `!today`.
- A mod's `!clear` with no target did nothing. It now lists the targets: `!clear done`, `!clear all`, `!clear @user`.
- Two open bot pages no longer run each chat command twice.
- The bot reconnects on its own when the Twitch chat connection silently drops, re-sends a
  reply Twitch rejected as a duplicate, and explains chat-mode, ban and timeout errors.
- When the bot account's Twitch login can no longer be refreshed, the bot page shows a
  clear "reconnect the bot account" screen instead of retrying forever.
- The bot joins the right channel after you rename your Twitch account.
- The bot page no longer stalls when one API request hangs: requests time out after 30
  seconds and later chat commands keep processing.
- When a bot-login refresh fails, other waiting requests report the failure at once
  instead of reusing the rejected token; a reconnect also clears any stuck refresh lock.
- The bot page stops on a clear error for a malformed bot link or invalid IRC credentials
  instead of sitting on "Refreshing login".
- Disconnecting the bot account always finishes, even when Twitch is slow.
- A failed bot connection is reported as an error instead of "cancelled".
- Overlays keep showing their last good state through a failed poll or a page error
  instead of going blank on stream.
- Long task text from chat is cut without breaking an emoji in half.
- The "Retry" button on a failed-load toast works again.

## [1.1.0] - 2026-07-10

### Changed
- **Rebuilt on Cloudflare Workers** — the entire stack moved from Node.js + PostgreSQL +
  Docker to Cloudflare Workers + D1 (SQLite) + Hono, deployable on the free plan
  - Two workers (`dirework` web via OpenNext, `dirework-api` Hono) + D1, managed by Alchemy
  - Twitch chat bot now runs in a token-gated browser page (`/bot/<token>`) holding the
    IRC WebSocket — add it as an OBS browser source or pinned tab; command logic runs
    server-side via `bot.ingest`
  - Overlays switched from Server-Sent Events to polling with local countdown
  - Auth and dashboard API calls proxy same-origin through the web worker (workers.dev
    cookie isolation); overlays and the bot page talk to the API worker directly
  - Mutation logic extracted into shared services used by both the dashboard API and chat
    commands; timer/task command drift bugs fixed along the way
  - Security hardening from the pre-migration audit: bot OAuth tokens no longer sent to
    the browser, constant-time token comparison, bounded public inputs, chat task length
    and per-user caps
  - CI deploys on push to `main` via GitHub Actions + Alchemy
- Removed Docker, Docker Compose, Coolify, and PostgreSQL deployment paths (see the new
  Cloudflare deployment guide)
- Rewrote Getting Started, Deployment, and reference docs to match the real stack (Bun + Drizzle on Cloudflare D1 + Alchemy/Cloudflare Workers), correcting stale pnpm/Prisma/nixpacks instructions
- Corrected the bot OAuth callback path in docs to `/api/bot/callback/twitch`
- Consolidated duplicated timer formatting and route session guards into shared helpers (`formatClock`, `requireSession`)

### Added
- Single-owner architecture with a first-time setup flow — the first Twitch account to sign in claims the instance
- Redesigned documentation landing page with a "focus console" theme, three-step quick start, and ADHD-friendly copy
- Branded loading state (focus-ring spinner) and a warmer first-time setup screen
- Shared `DEFAULT_PHASE_LABELS` constant and Twitch brand color token to keep timer labels and buttons consistent
- Footer version readout (`v<version> · <commit>`) that polls the live deploy and
  prompts a **Reload** when a newer build has shipped — DireWork runs as a rolling
  build off `main`, so an open dashboard tab can outlive its own code

### Removed
- Dropped the never-implemented `ALLOWED_TWITCH_IDS` allowlist from docs and examples — single-owner login already restricts access

## [1.0.0] - 2026-02-12

### Added
- Pomodoro timer with configurable work/break/long break durations, automatic phase transitions, and cycle tracking
- Task list with Twitch chat integration — viewers add and manage tasks via chat commands
- OBS overlays (timer + task list) with transparent backgrounds and real-time SSE updates
- Timer overlay supports circle and rounded rectangle (squircle) progress ring shapes
- Task list overlay groups tasks by author with styled card containers and per-author done/total counts
- Scroll enabled/disabled toggle for task list overlay
- Twitch chat bot with configurable commands for tasks (!task, !done, !edit, !remove, !check, !next) and timer (!timer start/pause/resume/skip, !time, !eta)
- Bot account connection via separate OAuth flow with error feedback
- 18 customizable task bot response messages and 14 timer bot response messages
- Enable/disable toggles for task and timer command groups
- Command alias system for remapping bot commands
- Theme Center visual style editor with 11 presets (Default, Liquid Glass Light/Dark, Neon Cyberpunk, Cozy Cottage, Ocean Depths, Sakura, Retro Terminal, Minimal Light, Sunset, Twitch Purple)
- Timer preview animation toggle in Theme Center (play/pause live countdown simulation)
- Phase Labels editor for customizing timer overlay state labels (Focus, Break, Long Break, etc.)
- Dashboard with timer controls, task manager, overlay previews, and live timer status badge
- Task manager groups tasks by author with per-author pending/done counts
- Bot Settings page with two-column layout: sticky sidebar (bot account, toggles, aliases) + scrollable message editors
- Variable/placeholder reference panels in bot settings UI
- Overlay access via UUID tokens (no auth required), regenerable per user
- Server-Sent Events (SSE) for overlay real-time updates via tRPC subscriptions
- Tooltip component with glass styling on timer config labels
- Mobile hamburger navigation menu
- Skeleton loading states for dashboard, styles, and bot settings pages
- Sticky save/reset bars when unsaved changes exist
- Self-hosted single-user per instance with Twitch OAuth login
- CI/CD pipeline (GitHub Actions) with type-checking, build, and tests (Drizzle is schema-as-code, no codegen step)
- Vitest unit tests for config defaults, deep merge, config types, and theme presets
- Fumadocs documentation site with macOS 26 Liquid Glass purple theme
- Documentation covering getting started, features, deployment, chat commands, overlays, environment variables, Twitch OAuth, and troubleshooting
- Full SEO metadata (OpenGraph, Twitter cards, keywords) on documentation site
- Coolify deployment guide with Docker and PostgreSQL setup

### Architecture
- Turborepo + Bun workspaces monorepo with ESM throughout
- Next.js 16 (App Router) with React 19, React Compiler, and typed routes
- tRPC v11 with httpBatchLink, httpSubscriptionLink (SSE), and splitLink
- Better Auth with Twitch social provider (30-day sessions)
- Drizzle ORM with PostgreSQL 17 and 4 focused config models (timerConfig, timerStyle, taskStyle, botConfig)
- All config columns have Drizzle defaults — rows lazily provisioned on first access
- API maps flat DB columns to nested frontend objects via build/flatten helpers
- Overlays receive pre-built nested config objects from public API procedures
- In-process EventEmitter bus for SSE event routing
- Tailwind CSS v4 with shadcn/ui (base-lyra style) and Lucide icons
- Fumadocs documentation with Orama search, deployed to GitHub Pages
