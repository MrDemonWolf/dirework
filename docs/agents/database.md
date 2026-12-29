# Database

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
