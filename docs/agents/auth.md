# Authentication

### Authentication

- Better Auth on the api worker; browser reaches it through the web origin proxy.
  `baseURL` = web origin. Cookies sameSite lax/secure/httpOnly. First user to sign in
  claims the instance (`isOwner`); config singletons provisioned on session create.
  A later sign-in by anyone else is refused with the `instance_claimed` error code, which
  better-auth appends to the `errorCallbackURL` (`signInWithTwitch` in
  `lib/auth-client.ts` passes the bare page; `lib/sign-in-errors.ts` maps the code to copy,
  as it does the bot OAuth `/?error=not_authenticated|not_owner` redirects;
  `instance_claimed` also carries a `cta` linking to the deploy guide).
  `/` (`app/(app)/page.tsx`) sends the owner to `/dashboard` and an unclaimed instance to
  `/setup` (real 307s: no loading boundary wraps `/` or `/setup`, see "No loading boundary on
  `/` and `/setup`"), so only non-owners ever see it: it renders `viewer-landing.tsx`, a static
  server component (no queries, no polling; `viewer-landing.test.ts` pins it and the e2e
  spec `15-landing` asserts zero `/rpc` requests) built from `BRAND`, `DEMO_SESSION`
  (`components/stream-scene.tsx`) and the shared command rows (`lib/command-rows.ts`, also
  the Bot settings reference). The page reads `?error=` from `searchParams` and passes the
  resolved copy to the `sign-in-notice.tsx` island, which only strips the query via
  `history.replaceState`; `owner-sign-in.tsx` holds the one "Sign in with Twitch" button
  (the header's signed-out button hides on `/` and `/setup`). Docs links come from the web
  worker's `DOCS_URL` binding (`lib/landing-links.ts`). `/setup` (unclaimed only; a real 404
  once claimed) is built
  the same way: a static server component (`setup/setup-content.tsx`, pinned by
  `setup-page.test.ts`) with the `claim-button.tsx` island ("Claim with Twitch", error
  callback `/setup`), the same `?error=` notice, and `<StreamScene compact>` (overlays, no
  chat). Its headings are single text nodes because `00-first-run` greps the raw HTML.
  **Signed-out pages stay light:** every sign-in / sign-out handler (`owner-sign-in.tsx`,
  `claim-button.tsx`, the header's Sign in, the account menu's Sign out) loads the auth client
  on the click through `lib/load-auth-client.ts` (a failed chunk load after a deploy calls
  `location.reload()`), never a static import; and the signed-in dropdown
  (`components/account-menu.tsx`: Docs, Report a problem, a separator, a NEUTRAL Sign out) is
  a `next/dynamic` (SSR on) component `UserMenu` renders only with a session, so `/` and
  `/setup` never ship Base UI Menu or floating-ui. `account-menu.test.ts` pins both. The
  header logo links the owner to `/dashboard` (everyone else to `/`).
  "Claimed" = the `user` table has ANY row (`hasOwner`); there is no in-app ownership
  transfer — recovery from a squatted first deploy is the D1 reset documented in
  deployment/index.mdx ("Recovering an instance someone else claimed").
- Owner sign-in requests only the `openid` scope; the required email is a
  `<twitch sub>@users.twitch.invalid` placeholder (`twitchPlaceholderEmail`). Account
  linking is disabled (sign-in matches on the Twitch account row). The owner's own
  Twitch OAuth tokens are never stored (account create/update hooks null them) and
  sessions keep no IP or user agent; expired sessions, and expired `verification` rows
  (abandoned OAuth state; `purgeExpiredVerifications`, best-effort, a range on
  `verification_expires_at_idx` from `0024_verification_expires_idx`), are purged at
  sign-in. Migration
  `0014_scrub_owner_pii` scrubs rows written by earlier builds, but migrations apply before cutover, so a sign-in served
  by the old worker could write tokens back. The token scrub is therefore re-run after
  cutover on every deploy (`packages/infra/post-deploy.ts`, called from `alchemy.run.ts`)
  and at every sign-in (`scrubOwnerTokens`). `DISABLED_AUTH_PATHS`
  404s every better-auth route Dirework doesn't use; it only matches exact paths, so
  parameterized ones (`/reset-password/:token`) go in `DISABLED_AUTH_PATH_PREFIXES`,
  404ed by a small `onRequest` plugin. Twitch's id_token is
  signature-verified against its JWKS (`https://id.twitch.tv/oauth2/keys`, one extra fetch per
  sign-in) by `verifiedTwitchUser` in `packages/auth/src/index.ts`, because better-auth's own
  Twitch provider stopped verifying it after 1.7.11; `create-auth.test.ts` signs test tokens
  RS256, stubs the keys, and refuses a forged, expired or foreign token. A `hooks.before` on
  `/sign-in/social` replaces the whole `claims` parameter (`TWITCH_SIGN_IN_CLAIMS`): better-auth
  always adds `email`, and Twitch answers that with `insufficient_scope` when only `openid` is
  requested (#331).
- Bot account connection = separate OAuth flow on Hono: `/api/bot/authorize` →
  `/api/bot/callback/twitch` (state cookie, `BOT_SCOPES` in `@dirework/api/bot-permissions`
  = `chat:read chat:edit user:read:chat user:write:chat moderator:read:followers` — the
  browser bot speaks IRC, which needs the `chat:*` pair; the `user:*` Helix pair is unused
  but kept to avoid a future reconnect; `moderator:read:followers` is the Followers task
  access check. A bot connected before it keeps working: `user.me` returns
  `botAccount.missingScopes` (derived from the stored scopes, which are never returned), and
  Bot settings prompts one reconnect only when the level is Followers.
  `user:bot` is deliberately NOT requested until a server-side (EventSub) bot exists:
  Twitch asks apps to request only the scopes current features use;
  only Twitch's `access_denied` is a cancel — any other Twitch `error` is
  `authorization_failed`; error reasons surfaced as `?bot=error&reason=…` toasts — the dashboard maps the code to
  fixed copy via `botOAuthErrorMessage` and never renders the raw query param).
- Server components check sessions via `lib/server-session.ts` (`getServerSession()` —
  forwards cookies to the api worker; null without a fetch when the request carries no
  better-auth session cookie). Never import `@dirework/auth` or `@dirework/db`
  in apps/web. It returns only `ServerSession` = `{ user: { name, image, isOwner } }`,
  built field by field (`toServerSession`, `isOwner` only from a JSON `true`), never
  better-auth's get-session body: pages pass the session to client components (`Header`,
  `UserMenu`, `Dashboard`), whose props are serialized into the RSC payload, and that body
  carries the raw `session.token` the HttpOnly cookie keeps from scripts, the session id and
  the placeholder email. A field the UI needs is added to `ServerSession` by name;
  `server-session.test.ts` fails if a token, id, IP, user agent or email gets through.
