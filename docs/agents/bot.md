# Twitch bot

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
