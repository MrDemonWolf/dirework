import { BUILD_ID_HEADER } from "@dirework/api/build-id";
import { TRPC_MAX_BATCH_SIZE } from "@dirework/api/config-shared";
import { createContext } from "@dirework/api/context";
import { appRouter } from "@dirework/api/routers/index";
import { createAuth } from "@dirework/auth";
import { env } from "@dirework/env/server";
import { trpcServer } from "@hono/trpc-server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { botOAuth } from "./routes/bot-oauth";
import { buildIdHeader } from "./lib/build-id";
import { getRequestId, requestLogger } from "./lib/logger";
import { missingRateLimitBindings, rateLimiter } from "./lib/rate-limit";
import { requireJsonMutations } from "./lib/require-json";
import { recordError, recordMetric } from "./lib/telemetry";
import { trpcErrorReporter } from "./lib/trpc-error";

/**
 * Global request-body cap. Every real request here is small — tRPC inputs are
 * zod-bounded (chat messages max 600 chars, tokens max 128) and the auth routes
 * take form posts — so this only ever rejects abuse. Enforced before any
 * handler parses or buffers the body.
 */
const MAX_BODY_BYTES = 128 * 1024;

const app = new Hono();

app.use(requestLogger());
// Every answer names the deploy it came from, so an OBS overlay or bot page left open across a
// deploy reloads itself once (apps/web/src/lib/deploy-reload.ts). Outermost, so rate-limited
// and error answers carry it too.
app.use(buildIdHeader(env.BUILD_ID));
// This origin serves credentials, OAuth redirects, and user state. Never let a
// browser, intermediary, or edge cache retain those responses.
app.use(async (c, next) => {
  c.header("Cache-Control", "no-store, max-age=0");
  c.header("Pragma", "no-cache");
  await next();
});
/**
 * Security headers on the API worker, mirroring the web worker's. This
 * origin only ever returns JSON and OAuth redirects — never HTML — so the CSP
 * is locked all the way down and framing is denied outright. `nosniff` matters
 * most here: it stops a JSON response being coerced into an executable type.
 */
app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
    xFrameOptions: "DENY",
    xContentTypeOptions: "nosniff",
    referrerPolicy: "strict-origin-when-cross-origin",
    strictTransportSecurity: "max-age=63072000; includeSubDomains; preload",
  }),
);
app.use(
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Payload too large" }, 413),
  }),
);
// Abuse brake on the public/token-gated surface. Runs before CORS and the
// route handlers so a flood is rejected as cheaply as possible.
app.use(rateLimiter());
app.use(
  "/*",
  cors({
    origin: env.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
    // The token pages read the build id cross-origin (publicTrpc goes direct to this worker).
    exposeHeaders: [BUILD_ID_HEADER],
    // Overlays poll with preflighted POSTs; caching the preflight (7200s is
    // Chromium's cap) keeps it from adding a Worker request to most polls.
    maxAge: 7200,
  }),
);

app.on(["POST", "GET"], "/api/auth/*", (c) => createAuth().handler(c.req.raw));

// Bot-account OAuth (second Twitch OAuth flow) — mounted before tRPC.
app.route("/api/bot", botOAuth);

/**
 * Liveness: is this worker running at all? No dependencies on purpose — a D1
 * outage must not make the worker look dead and trigger a pointless redeploy.
 */
app.get("/health", (c) => c.json({ status: "ok" }));

/**
 * Readiness: can we actually serve traffic? Pings D1 with the cheapest possible
 * query. Returns 503 (not 500) when the database is unreachable so a checker can
 * distinguish "starting/degraded" from "broken". The error body is deliberately
 * generic — the D1 error text can echo SQL.
 *
 * `limits` is `ok`, or `missing:RL_AUTH,…` naming the rate-limit bindings that
 * did not attach. It never changes the status: the limiter fails open by
 * design, so a lost binding must not make the worker look down and flap every
 * uptime monitor — the post-deploy smoke check (packages/infra/smoke.ts) is
 * what requires `ok`, so a deploy whose bindings did not bind fails there.
 */
app.get("/ready", async (c) => {
  // A property check on the env, never a limit() call, so the probe stays free.
  const missing = missingRateLimitBindings(env);
  const limits = missing.length > 0 ? `missing:${missing.join(",")}` : "ok";
  try {
    // Straight at the D1 binding — the cheapest possible round trip, and it
    // avoids pulling drizzle into the worker just for a health probe.
    await env.DB.prepare("select 1").first();
    return c.json({ status: "ready", db: "ok", limits });
  } catch (error) {
    recordMetric("db.error", { requestId: getRequestId(c), label: "readiness" });
    recordError({ error, requestId: getRequestId(c), url: c.req.url, reason: "readiness_db_ping" });
    return c.json({ status: "degraded", db: "unreachable", limits }, 503);
  }
});

// Registered after cors, so preflights are still answered by the cors middleware.
app.use("/trpc/*", requireJsonMutations());
// Built per request so the error hook can close over the Hono context (request
// id) — see trpcErrorReporter.
app.use("/trpc/*", (c, next) =>
  trpcServer({
    router: appRouter,
    createContext: (_opts, context) => {
      return createContext({
        context,
        // crash.report's one metric line; the label is `<surface>:<error name>`, both held
        // to closed sets by its input schema.
        recordClientCrash: (label) =>
          recordMetric("client.crash", { requestId: getRequestId(c), label }),
      });
    },
    // The rate limiter charges a request once, so the batch size bounds how
    // many procedures one limiter token can buy.
    maxBatchSize: TRPC_MAX_BATCH_SIZE,
    onError: trpcErrorReporter(c),
  })(c, next),
);

/**
 * The api origin serves no page, so a person who opens it (the Deploy to Cloudflare
 * page's "Visit" link opens this Worker, the one it connected) is sent to the web app.
 * The target is the configured web origin, never anything from the request, so this can
 * never be an open redirect. Liveness lives at /health.
 */
app.get("/", (c) => c.redirect(env.BETTER_AUTH_URL, 302));

/**
 * Last-resort error handler. Logs a REDACTED record (error name only — never
 * the message or stack, which can echo SQL, URLs with OAuth codes, or user
 * text) and returns a generic body carrying just the request id, so an operator
 * can correlate a user report with the log line without anything leaking to the
 * client.
 */
app.onError((error, c) => {
  const requestId = getRequestId(c);
  recordError({ error, requestId, url: c.req.url });
  return c.json({ error: "Internal server error", requestId }, 500);
});

export default app;
