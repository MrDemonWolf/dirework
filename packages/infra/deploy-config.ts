import { execSync } from "node:child_process";
// A relative import, not a workspace dependency: overlay-kit's "." entry is plain,
// import-free TypeScript, so tsx runs it as is and infra gains no package edge.
import { BRAND } from "../overlay-kit/src/index";

const REQUIRED_DEPLOY_VALUES = [
  "CLOUDFLARE_API_TOKEN",
  "ALCHEMY_PASSWORD",
  "BETTER_AUTH_SECRET",
  "PROXY_SECRET",
  "TWITCH_CLIENT_ID",
  "TWITCH_CLIENT_SECRET",
  "BETTER_AUTH_URL",
  "CORS_ORIGIN",
] as const;

export type DeployEnvironment = Record<string, string | undefined>;

/**
 * The api worker's build id: the same `git rev-parse --short HEAD` the web build bakes into
 * NEXT_PUBLIC_COMMIT_SHA (apps/web/next.config.ts) and `/version.json`, so a token page can
 * tell whether the api it talks to runs its own build. "dev" without git, which the api never
 * sends (`isBuildId`).
 */
export function resolveBuildId(
  revParse: () => string = () => execSync("git rev-parse --short HEAD").toString(),
): string {
  try {
    return revParse().trim() || "dev";
  } catch {
    return "dev";
  }
}

/**
 * Workers compatibility date for BOTH workers. Pinned so an Alchemy/miniflare
 * bump can never silently change runtime behaviour; apps/server's dry-run
 * bundle check uses the same date (asserted by a test). Bump deliberately.
 */
export const COMPATIBILITY_DATE = "2026-04-24";

/**
 * Alchemy stage for deploy/destroy. Alchemy otherwise defaults to $USER, so CI
 * (hosted runner user "runner") and a laptop wrote state under different keys
 * and a local destroy could not see a CI deploy. Pinned to the key CI has
 * always used so existing state carries over unchanged.
 */
export const DEPLOY_STAGE = "runner";

/**
 * Both workers' DOCS_URL when the operator leaves it unset: the public docs site
 * (`BRAND.links.docs`). The api worker's !dwhelp reply and the web landing's docs links
 * read it; apps/web's landing-links.ts falls back to the same value.
 */
export const DEFAULT_DOCS_URL = BRAND.links.docs;

export function resolveDeployStage(env: DeployEnvironment): string {
  return env.ALCHEMY_STAGE?.trim() || DEPLOY_STAGE;
}

export function isCiRun(env: DeployEnvironment): boolean {
  return env.CI === "true";
}

export function isDevelopmentRun(argv: readonly string[]): boolean {
  return argv.includes("--dev");
}

/**
 * Per-run shared secret the dev-login endpoint requires (x-dev-login-secret).
 * `next dev` and the local api proxy listen on every interface, so without it
 * anyone on the LAN could mint an owner session while DEV_LOGIN is on. Empty
 * whenever the server flag is off; otherwise DEV_LOGIN_SECRET if the developer
 * pinned one, else a fresh random value printed to the `bun run dev` terminal.
 */
export function resolveDevLoginSecret(
  env: DeployEnvironment,
  serverFlag: "true" | "false",
  generate: () => string = () => crypto.randomUUID(),
): string {
  if (serverFlag !== "true") return "";
  return env.DEV_LOGIN_SECRET?.trim() || generate();
}

/**
 * Fixed password for Alchemy's LOCAL state only. `bun run dev` keeps state in
 * packages/infra/.alchemy and encrypts the secrets it records (PROXY_SECRET,
 * the Twitch keys) with ALCHEMY_PASSWORD; with none set, a later run fails with
 * "Cannot deserialize secret without password" (#225). The values it guards are
 * dev-only and the files never leave the machine, so a constant is enough.
 */
export const LOCAL_DEV_ALCHEMY_PASSWORD = "dirework-local-dev-state-not-a-real-secret";

/**
 * Password Alchemy encrypts state secrets with: ALCHEMY_PASSWORD when set (always,
 * for deploys: productionEnvironmentErrors requires it), else the fixed local one.
 */
export function resolveAlchemyPassword(env: DeployEnvironment, isDevelopment: boolean): string {
  const pinned = env.ALCHEMY_PASSWORD?.trim();
  if (pinned) return pinned;
  if (!isDevelopment) {
    throw new Error("ALCHEMY_PASSWORD is required for production deploys");
  }
  return LOCAL_DEV_ALCHEMY_PASSWORD;
}

/**
 * The api worker's rate-limit bindings for this run: all of them for a deploy, none
 * for local dev. alchemy 0.94 builds miniflare's ratelimit options without the
 * namespace_id miniflare 4.20260708 requires, so `bun run dev` crashed with
 * ERR_VALIDATION. The limiter fails open when a binding is absent
 * (apps/server/src/lib/rate-limit.ts), so dev just isn't rate limited. Typed as the
 * full set so the worker's Env keeps them. Drop the dev skip once Alchemy passes
 * namespace_id through.
 */
export function rateLimitBindingsFor<T extends Record<string, unknown>>(
  bindings: T,
  isDevelopment: boolean,
): T {
  return isDevelopment ? ({} as T) : bindings;
}

/**
 * Shared secret bound to BOTH workers: the web worker HMACs the browser's IP
 * with it when proxying to the api worker, which trusts the forwarded IP for
 * rate-limit keying only when the HMAC verifies (packages/api/src/proxy-identity.ts).
 * Production requires PROXY_SECRET (productionEnvironmentErrors); local dev
 * uses a pinned PROXY_SECRET or a fresh per-run value — both workers receive
 * the same one, so it never needs to be configured by hand.
 */
export function resolveProxySecret(
  env: DeployEnvironment,
  isDevelopment: boolean,
  generate: () => string = () => `${crypto.randomUUID()}${crypto.randomUUID()}`,
): string {
  const pinned = env.PROXY_SECRET?.trim();
  if (pinned) return pinned;
  if (!isDevelopment) {
    throw new Error("PROXY_SECRET is required for production deploys");
  }
  return generate();
}

/**
 * Resolve the two dev-login bindings defensively. Production commands always
 * receive disabled values, even before the stricter environment assertion runs.
 */
export function getDevLoginSettings(env: DeployEnvironment, argv: readonly string[]) {
  const isDevelopment = isDevelopmentRun(argv);
  return {
    server: isDevelopment && env.DEV_LOGIN === "true" ? "true" : "false",
    client: isDevelopment && env.NEXT_PUBLIC_DEV_LOGIN === "true" ? "true" : "",
  } as const;
}

/**
 * Push a redacted error unless `value` is a bare https origin. Shared with the Deploy to
 * Cloudflare path (workers-builds.ts), which validates its own origins the same way.
 */
export function validateOrigin(name: string, value: string, errors: string[]): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") {
      errors.push(`${name} must use https in production`);
    }
    if (url.username || url.password || url.search || url.hash) {
      errors.push(`${name} must not include credentials, a query, or a fragment`);
    }
    if (value !== url.origin) {
      errors.push(`${name} must be an origin only (for example https://app.example.com)`);
    }
    return url;
  } catch {
    errors.push(`${name} must be a valid absolute URL`);
    return null;
  }
}

/** Push a redacted error when an optional URL is set but not https (also workers-builds.ts). */
export function validateOptionalHttpsUrl(
  name: string,
  value: string | undefined,
  errors: string[],
): void {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") errors.push(`${name} must use https in production`);
    if (url.username || url.password) errors.push(`${name} must not include URL credentials`);
  } catch {
    errors.push(`${name} must be a valid absolute URL when set`);
  }
}

/** Return redacted validation errors; secret values are never interpolated. */
export function productionEnvironmentErrors(env: DeployEnvironment): string[] {
  const errors: string[] = [];

  for (const name of REQUIRED_DEPLOY_VALUES) {
    if (!env[name]?.trim()) errors.push(`${name} is required`);
  }
  if (isCiRun(env) && !env.ALCHEMY_STATE_TOKEN?.trim()) {
    errors.push("ALCHEMY_STATE_TOKEN is required in CI");
  }

  if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 32) {
    errors.push("BETTER_AUTH_SECRET must be at least 32 characters");
  }
  if (env.PROXY_SECRET && env.PROXY_SECRET.trim().length < 32) {
    errors.push("PROXY_SECRET must be at least 32 characters");
  }
  if (env.ALCHEMY_PASSWORD && env.ALCHEMY_PASSWORD.length < 32) {
    errors.push("ALCHEMY_PASSWORD must be at least 32 characters");
  }
  if (env.ALCHEMY_STATE_TOKEN && env.ALCHEMY_STATE_TOKEN.length < 32) {
    errors.push("ALCHEMY_STATE_TOKEN must be at least 32 characters");
  }

  if (env.BETTER_AUTH_URL) validateOrigin("BETTER_AUTH_URL", env.BETTER_AUTH_URL, errors);
  if (env.CORS_ORIGIN) validateOrigin("CORS_ORIGIN", env.CORS_ORIGIN, errors);
  if (env.BETTER_AUTH_URL && env.CORS_ORIGIN && env.BETTER_AUTH_URL !== env.CORS_ORIGIN) {
    errors.push("BETTER_AUTH_URL and CORS_ORIGIN must be the same web origin");
  }

  validateOptionalHttpsUrl("DOCS_URL", env.DOCS_URL, errors);
  validateOptionalHttpsUrl("PRIVACY_POLICY_URL", env.PRIVACY_POLICY_URL, errors);
  validateOptionalHttpsUrl("TERMS_OF_SERVICE_URL", env.TERMS_OF_SERVICE_URL, errors);

  if (env.DEV_LOGIN === "true" || env.NEXT_PUBLIC_DEV_LOGIN === "true") {
    errors.push("development login flags must be unset for production deploys");
  }

  return errors;
}

export function assertProductionEnvironment(env: DeployEnvironment): void {
  const errors = productionEnvironmentErrors(env);
  if (errors.length > 0) {
    throw new Error(`Invalid production deployment configuration:\n- ${errors.join("\n- ")}`);
  }
}
