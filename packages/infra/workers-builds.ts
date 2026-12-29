/**
 * The Deploy to Cloudflare button's deploy path (beta), pure parts. The side effects
 * (wrangler, the Cloudflare API, the web build) live in workers-builds-deploy.ts; every
 * decision it makes is a function here, so the logic is unit-tested.
 *
 * The button connects Workers Builds to ONE Worker: the api (`dirework-api`, the root
 * wrangler.jsonc). Its deploy command (`bun run deploy` → packages/infra `deploy` →
 * deploy.ts) runs workers-builds-deploy.ts whenever WORKERS_CI is "1", which:
 * 1. names both Workers (the web Worker is named after the api Worker),
 * 2. resolves both origins from the account's workers.dev subdomain (or build vars),
 * 3. applies the D1 migrations with wrangler (never Alchemy: the two keep different
 *    `d1_migrations` ledgers, so one database must only ever see one of them),
 * 4. generates BETTER_AUTH_SECRET / PROXY_SECRET the first time,
 * 5. deploys the api, 6. builds and 7. deploys the web Worker, api first like Alchemy
 *    (the expand/contract migration policy and deploy-reload.ts assume that order),
 * 8. runs the same post-deploy smoke check deploy.yml runs.
 *
 * Alchemy + GitHub Actions (alchemy.run.ts, deploy.yml) stays the supported path; this
 * file never runs there.
 */

import { stripVTControlCharacters } from "node:util";

import { buildSmokeConfig } from "../../apps/web/scripts/smoke-worker.mjs";
import {
  DEFAULT_DOCS_URL,
  type DeployEnvironment,
  validateOptionalHttpsUrl,
  validateOrigin,
} from "./deploy-config";

/** Workers Builds sets WORKERS_CI=1 in the build and deploy commands. */
export function isWorkersBuildsRun(env: DeployEnvironment): boolean {
  return env.WORKERS_CI === "1";
}

/**
 * The program deploy.ts imports: the button path under Workers Builds, Alchemy
 * everywhere else (a laptop's `bun run deploy`; deploy.yml calls alchemy.run.ts itself).
 */
export function deployEntryFor(
  env: DeployEnvironment,
): "./workers-builds-deploy" | "./alchemy.run" {
  return isWorkersBuildsRun(env) ? "./workers-builds-deploy" : "./alchemy.run";
}

/**
 * What the root `build` script runs (root-build.ts). Under Workers Builds nothing: the
 * deploy page pre-fills `bun run build`, and a full `turbo run build` there would spend
 * build minutes on the docs and fail on the web app, whose api URL only the deploy step
 * knows (the deploy command builds the web Worker itself). Everywhere else, `turbo run
 * build` with the caller's arguments (verify.yml passes `--filter='!web'`).
 */
export function rootBuildCommand(
  env: DeployEnvironment,
  args: readonly string[],
): { skip: string } | { command: string; args: string[] } {
  if (isWorkersBuildsRun(env)) {
    return {
      skip: "Workers Builds: nothing to build here; `bun run deploy` builds and deploys both Workers.",
    };
  }
  return { command: "turbo", args: ["run", "build", ...args] };
}

/** DIREWORK_DEPLOY_DRY_RUN=1: bundle both Workers with `--dry-run`, touch nothing remote. */
export function isDryRun(env: DeployEnvironment): boolean {
  return env.DIREWORK_DEPLOY_DRY_RUN === "1";
}

/** DIREWORK_DEPLOY_SKIP_WEB_BUILD=1: reuse an existing apps/web/.open-next build. */
export function skipsWebBuild(env: DeployEnvironment): boolean {
  return env.DIREWORK_DEPLOY_SKIP_WEB_BUILD === "1";
}

/** The api Worker's name in the root wrangler.jsonc and alchemy.run.ts. */
export const DEFAULT_API_WORKER_NAME = "dirework-api";

/**
 * Both Workers' names. The api is the connected Worker, so its name is whatever the
 * deploy page set (wrangler forces every deploy to WRANGLER_CI_OVERRIDE_NAME). The web
 * Worker is named after it, so a rename on the deploy page still pairs them:
 * `dirework-api` → `dirework`, `stream-api` → `stream`, `mine` → `mine-web`.
 */
export function workerNames(
  env: DeployEnvironment,
  configName: string = DEFAULT_API_WORKER_NAME,
): { api: string; web: string } {
  const api = env.WRANGLER_CI_OVERRIDE_NAME?.trim() || configName;
  const web = api.endsWith("-api") ? api.slice(0, -4) : `${api}-web`;
  return { api, web };
}

/** `https://<worker>.<subdomain>.workers.dev`. */
export function workersDevOrigin(workerName: string, subdomain: string): string {
  return `https://${workerName}.${subdomain}.workers.dev`;
}

/**
 * Both origins. The workers.dev ones by default; build variables override them for a
 * custom domain: BETTER_AUTH_URL (the web origin, like the Actions path) and
 * DIREWORK_API_URL (the api origin). Overrides must be bare https origins, validated by
 * the same rule assertProductionEnvironment applies.
 */
export function resolveOrigins(input: {
  env: DeployEnvironment;
  names: { api: string; web: string };
  subdomain: string;
}): { api: string; web: string; errors: string[] } {
  const { env, names, subdomain } = input;
  const errors: string[] = [];
  const web = env.BETTER_AUTH_URL?.trim() || workersDevOrigin(names.web, subdomain);
  const api = env.DIREWORK_API_URL?.trim() || workersDevOrigin(names.api, subdomain);
  validateOrigin("BETTER_AUTH_URL (web origin)", web, errors);
  validateOrigin("DIREWORK_API_URL (api origin)", api, errors);
  if (api === web) errors.push("The api and web origins must differ");
  return { api, web, errors };
}

/** False only when build variables override both origins (a custom domain on each). */
export function needsSubdomain(env: DeployEnvironment): boolean {
  return !(env.BETTER_AUTH_URL?.trim() && env.DIREWORK_API_URL?.trim());
}

/**
 * The account's workers.dev subdomain, read from the api Worker's URL in `wrangler
 * deploy` output (the fallback when the subdomain API can't be asked). Null when the
 * output names no such URL.
 */
export function parseWorkersDevSubdomain(output: string, workerName: string): string | null {
  const escaped = workerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`https://${escaped}\\.([a-z0-9-]+)\\.workers\\.dev\\b`, "i").exec(
    stripVTControlCharacters(output),
  );
  return match?.[1]?.toLowerCase() ?? null;
}

/**
 * The API token and account id the build hands wrangler. Cloudflare documents
 * CLOUDFLARE_*; its own templates read the legacy CF_* names, which wrangler still
 * accepts, so both are read (UNVERIFIED which one the button's build gets).
 */
export function cloudflareCredentials(
  env: DeployEnvironment,
  configAccountId?: string,
): { token?: string; accountId?: string } {
  const token = env.CLOUDFLARE_API_TOKEN?.trim() || env.CF_API_TOKEN?.trim() || undefined;
  const accountId =
    env.CLOUDFLARE_ACCOUNT_ID?.trim() ||
    env.CF_ACCOUNT_ID?.trim() ||
    configAccountId?.trim() ||
    undefined;
  return { token, accountId };
}

type CloudflareEnvelope = { success?: unknown; result?: unknown };

function resultOf(body: unknown): unknown {
  const envelope = body as CloudflareEnvelope | null;
  return envelope && envelope.success !== false ? envelope.result : undefined;
}

/** The account id from `GET /accounts`, only when the token sees exactly one account. */
export function singleAccountId(body: unknown): string | null {
  const accounts = resultOf(body);
  if (!Array.isArray(accounts) || accounts.length !== 1) return null;
  const id = (accounts[0] as { id?: unknown }).id;
  return typeof id === "string" && /^[0-9a-f]{32}$/.test(id) ? id : null;
}

/** The subdomain from `GET /accounts/{id}/workers/subdomain`; null when none is set up. */
export function subdomainFrom(body: unknown): string | null {
  const subdomain = (resultOf(body) as { subdomain?: unknown } | undefined)?.subdomain;
  return typeof subdomain === "string" && /^[a-z0-9-]+$/i.test(subdomain)
    ? subdomain.toLowerCase()
    : null;
}

/** Whether `GET /accounts/{id}/d1/database?name=<name>` lists a database with that name. */
export function d1DatabaseListed(body: unknown, name: string): boolean {
  const databases = resultOf(body);
  return (
    Array.isArray(databases) &&
    databases.some((database) => (database as { name?: unknown }).name === name)
  );
}

/**
 * Migrations before the api deploy (Alchemy's order), unless the database does not
 * exist yet: wrangler's migrations need the database, and the first `wrangler deploy`
 * is what creates a database the config names without an id. A brand-new database holds
 * no data, so the new api serving for the seconds before its migrations is harmless.
 * `exists` is null when it could not be checked; migrating first then fails with the
 * hint below rather than deploying an api over an unmigrated database.
 */
export function migrationOrder(input: {
  databaseId?: string;
  exists: boolean | null;
}): "migrate-first" | "deploy-first" {
  if (input.databaseId?.trim()) return "migrate-first";
  return input.exists === false ? "deploy-first" : "migrate-first";
}

/** What to print when `wrangler d1 migrations apply` fails. */
export const MIGRATION_FAILURE_HINT =
  "D1 migrations failed. The build's API token may lack D1 Edit: add it under Cloudflare → My Profile → API Tokens (the token Workers Builds created), then retry the build. Also check that the root wrangler.jsonc still binds the database as DB.";

/**
 * Secret names from `wrangler secret list --format json` stdout: the JSON list starts on
 * the first line that opens one (`[`, `[]` or `[{`), so a banner or a `[WARNING]` line
 * before it is skipped.
 */
export function parseSecretNames(stdout: string): Set<string> {
  const lines = stripVTControlCharacters(stdout).split("\n");
  const start = lines.findIndex((line) => /^\s*\[\s*(?:\{|\]|$)/.test(line));
  let parsed: unknown;
  try {
    parsed = start === -1 ? undefined : JSON.parse(lines.slice(start).join("\n"));
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed)) throw new Error("wrangler secret list printed no JSON list");
  return new Set(
    parsed
      .map((entry) => (entry as { name?: unknown }).name)
      .filter((name): name is string => typeof name === "string"),
  );
}

/**
 * True when `wrangler secret list` failed because the Worker does not exist yet (its
 * first deploy): that Worker simply holds no secrets. Any other failure (auth, network)
 * must stop the deploy, or a working instance would get freshly generated secrets.
 */
export function isMissingWorkerError(output: string): boolean {
  const text = stripVTControlCharacters(output);
  return /Worker "[^"]+"(?: \(env: [^)]+\))? not found/.test(text) || /\b10007\b/.test(text);
}

/** The secrets the Twitch app supplies; the deploy page asks for exactly these. */
export const TWITCH_SECRETS = ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET"] as const;

/** A 32-byte random secret, base64url (43 characters; both secrets need ≥ 32). */
export function generateSecret(randomBytes: (size: number) => Uint8Array): string {
  return Buffer.from(randomBytes(32)).toString("base64url");
}

export interface SecretPlan {
  /** Secrets to upload with each Worker's deploy (`--secrets-file`); never printed. */
  api: Record<string, string>;
  web: Record<string, string>;
  /** Names only, for the log. */
  generated: string[];
  errors: string[];
}

/**
 * Which secrets each deploy uploads. Existing secrets are never replaced, except
 * PROXY_SECRET, which both Workers must share: missing on the api, or with no web Worker
 * yet, a new value goes to both. A web Worker that exists without it is not ours: stop. BETTER_AUTH_SECRET is generated once. The Twitch pair comes from the deploy
 * page (set on the api Worker) or, failing that, from build variables; with neither,
 * the deploy fails with where to set them.
 */
export function planSecrets(input: {
  apiSecrets: ReadonlySet<string>;
  /** null when the web Worker does not exist yet. */
  webSecrets: ReadonlySet<string> | null;
  env: DeployEnvironment;
  apiName: string;
  webName: string;
  generate: () => string;
}): SecretPlan {
  const { apiSecrets, webSecrets, env, apiName, webName, generate } = input;
  const plan: SecretPlan = { api: {}, web: {}, generated: [], errors: [] };

  // DireWork's web Worker gets PROXY_SECRET with its first deploy, so one without it is
  // most likely another app whose name matches ours: deploying would replace it.
  if (webSecrets && !webSecrets.has("PROXY_SECRET")) {
    plan.errors.push(
      `A Worker named ${webName} already exists and has no PROXY_SECRET, so it does not look like DireWork's web app. Nothing was deployed, because deploying would replace it. Rename or delete that Worker, or start over from the deploy button with a different api Worker name.`,
    );
    return plan;
  }

  if (!apiSecrets.has("BETTER_AUTH_SECRET")) {
    plan.api.BETTER_AUTH_SECRET = generate();
    plan.generated.push("BETTER_AUTH_SECRET");
  }
  if (!apiSecrets.has("PROXY_SECRET") || !webSecrets) {
    const proxySecret = generate();
    plan.api.PROXY_SECRET = proxySecret;
    plan.web.PROXY_SECRET = proxySecret;
    plan.generated.push("PROXY_SECRET");
  }
  for (const name of TWITCH_SECRETS) {
    if (apiSecrets.has(name)) continue;
    const value = env[name]?.trim();
    if (value) plan.api[name] = value;
    else {
      plan.errors.push(
        `${name} is not set. Add it as a secret on the ${apiName} Worker (Cloudflare dashboard → Workers & Pages → ${apiName} → Settings → Variables and Secrets), then retry the build.`,
      );
    }
  }
  return plan;
}

/** The footer's optional legal pages, which only the web Worker reads. */
const OPTIONAL_PAGE_VARS = ["PRIVACY_POLICY_URL", "TERMS_OF_SERVICE_URL"] as const;

/** Build-variable problems on the button path (names only; values are never echoed). */
export function buttonEnvironmentErrors(env: DeployEnvironment): string[] {
  const errors: string[] = [];
  validateOptionalHttpsUrl("DOCS_URL", env.DOCS_URL?.trim(), errors);
  for (const name of OPTIONAL_PAGE_VARS) validateOptionalHttpsUrl(name, env[name]?.trim(), errors);
  if (env.DEV_LOGIN === "true" || env.NEXT_PUBLIC_DEV_LOGIN === "true") {
    errors.push("development login flags must be unset for production deploys");
  }
  return errors;
}

function varArg(name: string, value: string): string[] {
  return ["--var", `${name}:${value}`];
}

/**
 * Both legal-page vars on every web deploy, "" when the build variable is unset, the way
 * alchemy.run.ts binds them. Leaving an unset one out would not clear it: the Worker deploys
 * with keep_vars, so the URL from an earlier deploy would stay and the footer keep linking it.
 */
function optionalPageArgs(env: DeployEnvironment): string[] {
  return OPTIONAL_PAGE_VARS.flatMap((name) => varArg(name, env[name]?.trim() ?? ""));
}

/** The docs URL both Workers get: the build variable, or the public docs site. */
export function docsUrlFor(env: DeployEnvironment): string {
  return env.DOCS_URL?.trim() || DEFAULT_DOCS_URL;
}

/**
 * The api Worker's vars, as alchemy.run.ts binds them. DEV_LOGIN is always "false", so
 * a var left on the dashboard (keep_vars) can never turn the bypass on. Secrets never go
 * through --var (it would put them in the process list and the build log). Without a
 * web origin (the deploy that only discovers the workers.dev subdomain) the two vars
 * naming it are left out; the deploy right after it sets them.
 */
export function apiVarArgs(input: {
  env: DeployEnvironment;
  webOrigin?: string;
  buildId: string;
}): string[] {
  const { env, webOrigin, buildId } = input;
  return [
    ...(webOrigin
      ? [...varArg("BETTER_AUTH_URL", webOrigin), ...varArg("CORS_ORIGIN", webOrigin)]
      : []),
    ...varArg("BUILD_ID", buildId),
    ...varArg("DOCS_URL", docsUrlFor(env)),
    ...varArg("DEV_LOGIN", "false"),
  ];
}

/** The web Worker's vars, as alchemy.run.ts binds them (PROXY_SECRET is a secret). */
export function webVarArgs(input: {
  env: DeployEnvironment;
  apiOrigin: string;
  webOrigin: string;
}): string[] {
  const { env, apiOrigin, webOrigin } = input;
  return [
    ...varArg("NEXT_PUBLIC_SERVER_URL", apiOrigin),
    ...varArg("BETTER_AUTH_URL", webOrigin),
    ...varArg("DOCS_URL", docsUrlFor(env)),
    ...optionalPageArgs(env),
  ];
}

/**
 * The two variables wrangler uses to force every deploy onto the connected Worker
 * (WRANGLER_CI_OVERRIDE_NAME replaces the name, WRANGLER_CI_MATCH_TAG must match the
 * Worker's tag). The web deploy runs with both unset, or it would overwrite the api.
 */
export const CI_WORKER_PIN_VARS = ["WRANGLER_CI_OVERRIDE_NAME", "WRANGLER_CI_MATCH_TAG"] as const;

/**
 * Where wrangler writes its ND-JSON deploy record; Workers Builds reads it to report the
 * connected Worker's deployment. Unset for the web deploy, so that record only ever
 * describes the api Worker.
 */
export const WRANGLER_OUTPUT_FILE_VARS = [
  "WRANGLER_OUTPUT_FILE_PATH",
  "WRANGLER_OUTPUT_FILE_DIRECTORY",
] as const;

/**
 * The environment for each child process. `api`: the build's own (minus wrangler
 * telemetry). `web` (the web Worker's wrangler calls): the CI pin and output-file vars
 * removed. `web-build` (`bun run build:worker`): the same, with env validation ON (no
 * SKIP_ENV_VALIDATION), the api origin baked in, and the dev-login button off.
 * Credentials and everything else pass through untouched.
 */
export function childEnv(
  env: DeployEnvironment,
  target: "api" | "web" | { webBuild: { apiOrigin: string } },
): DeployEnvironment {
  const child: DeployEnvironment = { ...env, WRANGLER_SEND_METRICS: "false" };
  if (target === "api") return child;
  for (const name of [...CI_WORKER_PIN_VARS, ...WRANGLER_OUTPUT_FILE_VARS]) delete child[name];
  if (target === "web") return child;
  delete child.SKIP_ENV_VALIDATION;
  child.NEXT_PUBLIC_SERVER_URL = target.webBuild.apiOrigin;
  child.NEXT_PUBLIC_DEV_LOGIN = "";
  return child;
}

/**
 * Observability for both Workers, the wrangler spelling of alchemy.run.ts's: invocation
 * logs and traces persist full URLs (bot/overlay tokens, OAuth codes), so only the app's
 * redacted console JSON is kept.
 */
export const WRANGLER_OBSERVABILITY = {
  enabled: true,
  logs: { enabled: true, invocation_logs: false },
  traces: { enabled: false },
} as const;

/**
 * The web Worker's wrangler config: the runtime smoke check's (one builder for the
 * entrypoint, assets, flags and keep_names, apps/web/scripts/smoke-worker.mjs) without
 * its placeholder vars, minified like Alchemy's upload (`bundle.minify`), with
 * workers.dev on and preview URLs off like `previewSubdomains: false`. Absolute paths,
 * so it can be written anywhere.
 */
export function webWorkerConfig(input: {
  webDir: string;
  name: string;
  compatibilityDate: string;
}) {
  const { vars: _placeholders, ...smoke } = buildSmokeConfig({
    webDir: input.webDir,
    compatibilityDate: input.compatibilityDate,
  });
  return {
    ...smoke,
    name: input.name,
    minify: true,
    workers_dev: true,
    preview_urls: false,
    keep_vars: true,
    observability: WRANGLER_OBSERVABILITY,
  };
}

/**
 * The api Worker's BUILD_ID: the git short sha (resolveBuildId, the same command the web
 * build bakes into version.json), else the first 7 characters of WORKERS_CI_COMMIT_SHA.
 */
export function buildIdFor(env: DeployEnvironment, gitBuildId: string): string {
  if (gitBuildId && gitBuildId !== "dev") return gitBuildId;
  return env.WORKERS_CI_COMMIT_SHA?.trim().slice(0, 7) || "dev";
}

/** The commit the smoke check expects the web Worker to report (full sha, prefix-matched). */
export function expectedShaFor(env: DeployEnvironment, gitSha: string): string {
  return env.WORKERS_CI_COMMIT_SHA?.trim() || gitSha.trim();
}

/** Strip `//` and `/* *\/` comments (outside strings) so JSON.parse reads a JSONC file. */
export function stripJsonComments(source: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (inString) {
      out += char;
      if (char === "\\") out += source[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i++;
    } else {
      out += char;
    }
  }
  return out;
}

/** The fields of the root wrangler.jsonc the deploy reads. */
export interface RootWranglerConfig {
  name: string;
  account_id?: string;
  d1_databases: { binding: string; database_name: string; database_id?: string }[];
}

/** Parse the root wrangler.jsonc and pick out the DB binding. */
export function readRootConfig(source: string): {
  config: RootWranglerConfig;
  database: { name: string; id?: string };
} {
  const config = JSON.parse(stripJsonComments(source)) as RootWranglerConfig;
  const database = config.d1_databases?.find((entry) => entry.binding === "DB");
  if (!config.name || !database?.database_name) {
    throw new Error("wrangler.jsonc must name the Worker and bind a D1 database as DB");
  }
  return { config, database: { name: database.database_name, id: database.database_id } };
}

/** The closing summary: where to go next. */
export function deploySummary(origins: { api: string; web: string }): string {
  return [
    "DireWork is deployed.",
    `  Web: ${origins.web}  ← open it now and Claim with Twitch before anyone else can`,
    `  API: ${origins.api}  (its own URL redirects to the web app)`,
    "  Twitch app redirect URLs (https://dev.twitch.tv/console/apps):",
    `    ${origins.web}/api/auth/callback/twitch`,
    `    ${origins.web}/api/bot/callback/twitch`,
  ].join("\n");
}
