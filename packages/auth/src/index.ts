import { and, count, eq, isNotNull, lt, or } from "drizzle-orm";
import { createDb, type DbClient } from "@dirework/db";
import { provisionSingletonRows } from "@dirework/db/provision";
import * as schema from "@dirework/db/schema";
import { env } from "@dirework/env/server";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { validateToken } from "better-auth/oauth2";
import type { TwitchProfile } from "better-auth/social-providers";

import { devLoginPlugin, isDevLoginEnabled } from "./dev-login";
import { persistTwitchIdFromAccount } from "./twitch-identity";

/** Returns true if an owner account already exists in the database. */
export async function hasOwner(db: DbClient = createDb()): Promise<boolean> {
  const [row] = await db.select({ count: count() }).from(schema.user);
  return (row?.count ?? 0) > 0;
}

/** Error code for a sign-in that would create a second user. */
export const INSTANCE_CLAIMED_ERROR = "instance_claimed";

/**
 * The single-user gate: the first user to be created claims the instance as
 * owner; every later user creation is refused. Wired as the user-create hook.
 */
export async function claimInstance<T extends Record<string, unknown>>(db: DbClient, user: T) {
  if (await hasOwner(db)) {
    // better-auth's OAuth callback turns `body.code` into the `?error=` code on
    // the sign-in redirect, so it is a stable, machine-readable token the web
    // app maps to its own copy (apps/web/src/lib/sign-in-errors.ts). The code
    // is load-bearing since better-auth 1.7: an APIError without one is
    // rethrown as a bare 403 JSON response instead of a redirect (1.6 used the
    // message). The message stays the same token for the error_description.
    throw new APIError("FORBIDDEN", {
      code: INSTANCE_CLAIMED_ERROR,
      message: INSTANCE_CLAIMED_ERROR,
    });
  }
  return { data: { ...user, isOwner: true } };
}

/** Delete expired session rows (runs at sign-in, so it costs no extra requests). */
export async function purgeExpiredSessions(db: DbClient, now: Date = new Date()): Promise<void> {
  await db.delete(schema.session).where(lt(schema.session.expiresAt, now));
}

/**
 * Delete expired better-auth verification rows (OAuth state from sign-ins that
 * were started and never finished). better-auth removes a row when its flow
 * completes, so only abandoned ones pile up. An index range DELETE on
 * `verification_expires_at_idx`, run beside the session purge at sign-in: no
 * cron, no extra request. Best-effort — housekeeping never fails a sign-in.
 */
export async function purgeExpiredVerifications(
  db: DbClient,
  now: Date = new Date(),
): Promise<void> {
  try {
    await db.delete(schema.verification).where(lt(schema.verification.expiresAt, now));
  } catch {
    // Left for the next sign-in.
  }
}

/**
 * Null any owner Twitch OAuth tokens still stored on account rows. The account
 * hooks stop new writes, and migration 0014 scrubbed old rows once, but that
 * migration applies before the new workers go live: a sign-in served by the
 * previous build during the deploy can still write tokens back. Running this
 * idempotent scrub at every sign-in closes that window. Bot credentials live in
 * `bot_account` and are untouched.
 */
export async function scrubOwnerTokens(db: DbClient): Promise<void> {
  await db
    .update(schema.account)
    .set({ accessToken: null, refreshToken: null, idToken: null })
    .where(
      and(
        eq(schema.account.providerId, "twitch"),
        or(
          isNotNull(schema.account.accessToken),
          isNotNull(schema.account.refreshToken),
          isNotNull(schema.account.idToken),
        ),
      ),
    );
}

/**
 * better-auth requires a unique email per user, but Dirework never needs the
 * owner's real one, so the email scope is not requested. A per-Twitch-account
 * address on the reserved .invalid TLD satisfies the requirement, can never
 * receive mail, and cannot collide with (or be linked to) another account.
 * Migration 0014_scrub_owner_pii rewrites older rows to this same format.
 */
export function twitchPlaceholderEmail(twitchId: string): string {
  return `${twitchId}@users.twitch.invalid`;
}

/**
 * The id_token claims sign-in asks Twitch for: the login name and avatar the user menu shows
 * (`sub` is always present). better-auth adds email/email_verified to any list passed as the
 * provider's `claims`, and Twitch refuses those without user:read:email (`insufficient_scope`,
 * #331), so the hook below replaces the whole parameter instead.
 */
const TWITCH_SIGN_IN_CLAIMS = JSON.stringify({
  id_token: { preferred_username: null, picture: null },
});

/**
 * The user a Twitch id_token names, or null unless Twitch signed it for this app. better-auth's
 * own Twitch provider only decodes the token (it verified it in 1.7.11, not since 1.7.16).
 */
async function verifiedTwitchUser(idToken: string | undefined, clientId: string) {
  if (!idToken) return null;
  try {
    const { payload } = await validateToken<TwitchProfile>(
      idToken,
      "https://id.twitch.tv/oauth2/keys",
      {
        issuer: "https://id.twitch.tv/oauth2",
        audience: clientId,
        algorithms: ["RS256"],
        requiredClaims: ["iss", "sub", "aud", "exp", "iat"],
        clockTolerance: 30,
      },
    );
    if (!payload.sub) return null;
    return {
      user: {
        name: payload.preferred_username,
        image: payload.picture,
        email: twitchPlaceholderEmail(payload.sub),
        emailVerified: false,
        twitchId: payload.sub,
      },
      data: payload,
    };
  } catch {
    // A bad signature, claim or key fetch: better-auth turns null into a sign-in error.
    return null;
  }
}

/**
 * better-auth routes Dirework never uses. Several would hand out or rotate the
 * owner's Twitch tokens or mutate the owner row; disabled paths return 404.
 */
export const DISABLED_AUTH_PATHS = [
  "/update-user",
  "/update-session",
  "/delete-user",
  "/delete-user/callback",
  "/change-email",
  "/change-password",
  "/sign-up/email",
  "/sign-in/email",
  "/reset-password",
  "/request-password-reset",
  "/verify-password",
  "/verify-email",
  "/send-verification-email",
  "/link-social",
  "/unlink-account",
  "/list-accounts",
  "/get-access-token",
  "/refresh-token",
  "/account-info",
];

/**
 * Parameterized routes Dirework never uses. better-auth's `disabledPaths` only
 * matches exact paths, so `/reset-password/:token` (the GET target of a
 * password-reset email link; email/password is off) can't be listed there.
 * Matched by prefix in `disabledRoutePrefixesPlugin` instead.
 */
export const DISABLED_AUTH_PATH_PREFIXES = ["/reset-password/"];

/** 404s every request under `DISABLED_AUTH_PATH_PREFIXES` before any endpoint runs. */
function disabledRoutePrefixesPlugin(): BetterAuthPlugin {
  return {
    id: "dirework-disabled-route-prefixes",
    // better-auth's default basePath; apps/server mounts it at /api/auth/* and
    // Dirework never overrides it.
    onRequest: async (request) => {
      const path = new URL(request.url).pathname;
      if (DISABLED_AUTH_PATH_PREFIXES.some((prefix) => path.startsWith(`/api/auth${prefix}`))) {
        return { response: new Response("Not Found", { status: 404 }) };
      }
    },
  };
}

/** The owner's own Twitch OAuth tokens are never used, so they are never stored. */
const DROPPED_OWNER_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

/**
 * Per-request better-auth factory — Workers isolate per request, so there are
 * no module-level auth/db singletons. Call inside a request handler.
 *
 * Cookie topology: the browser only ever talks to the WEB worker origin
 * (env.BETTER_AUTH_URL); the web app's app/api/auth/[...all] route handler
 * proxies /api/auth/* same-origin to this API worker, forwarding redirects
 * and Set-Cookie verbatim. From the browser's perspective everything is
 * same-origin, so
 * cookies are plain host-only sameSite=lax + secure + httpOnly — no
 * sameSite=none, no crossSubDomainCookies. Other workers under the same
 * <account>.workers.dev are same-site, so Lax is not a CSRF boundary; the api
 * worker's JSON-only /trpc guard is.
 */
export function createAuth() {
  const db = createDb();

  return betterAuth({
    database: drizzleAdapter(db, { provider: "sqlite", schema }),

    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.CORS_ORIGIN],

    emailAndPassword: {
      enabled: false,
    },
    disabledPaths: DISABLED_AUTH_PATHS,
    // One provider, one identity: never attach a second Twitch account to the
    // owner because it shares the owner's email. Sign-ins match on the Twitch
    // account id instead, so the owner's own sign-ins are unaffected.
    account: {
      accountLinking: { enabled: false },
    },
    // DEV ONLY: the bypass-login endpoint (POST /api/auth/dev-login) exists only
    // when DEV_LOGIN==="true". Unset in prod → plugin unregistered → route 404s.
    // The endpoint also requires the per-run DEV_LOGIN_SECRET header.
    plugins: [
      disabledRoutePrefixesPlugin(),
      ...(isDevLoginEnabled(env.DEV_LOGIN) ? [devLoginPlugin(env.DEV_LOGIN_SECRET)] : []),
    ],
    socialProviders: {
      twitch: {
        clientId: env.TWITCH_CLIENT_ID,
        clientSecret: env.TWITCH_CLIENT_SECRET,
        // openid only: without user:read:email Twitch never returns the email.
        disableDefaultScope: true,
        scope: ["openid"],
        getUserInfo: ({ idToken }) => verifiedTwitchUser(idToken, env.TWITCH_CLIENT_ID),
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24,
    },
    user: {
      additionalFields: {
        twitchId: { type: "string", required: false, input: false },
        displayName: { type: "string", required: false, input: false },
        isOwner: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    advanced: {
      // Session rows never record the client IP. Abuse limiting is the
      // Cloudflare rate-limit binding on the api worker, not better-auth's.
      ipAddress: { disableIpTracking: true },
      defaultCookieAttributes: {
        sameSite: "lax",
        secure: true,
        httpOnly: true,
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/social") return;
        return {
          context: {
            body: { ...ctx.body, additionalParams: { claims: TWITCH_SIGN_IN_CLAIMS } },
          },
        };
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: (user) => claimInstance(db, user),
        },
      },
      account: {
        create: {
          before: async (account) => ({ data: { ...account, ...DROPPED_OWNER_TOKENS } }),
          after: async (account) => {
            await persistTwitchIdFromAccount(db, account);
          },
        },
        update: {
          before: async (account) => ({ data: { ...account, ...DROPPED_OWNER_TOKENS } }),
        },
      },
      session: {
        create: {
          // Nothing reads the user agent or IP, so sessions don't keep them.
          before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }),
          after: async () => {
            // Provision singleton config rows on every login — shared
            // implementation in @dirework/db/provision (also used by the
            // API's lazy provisioning, so the two paths cannot drift).
            await provisionSingletonRows(db);
            await purgeExpiredSessions(db);
            await purgeExpiredVerifications(db);
            await scrubOwnerTokens(db);
          },
        },
      },
    },
  });
}
