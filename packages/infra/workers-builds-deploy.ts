// The Deploy to Cloudflare button's deploy command (beta): deploy.ts imports this under
// Workers Builds (WORKERS_CI=1). It deploys BOTH Workers from the one build Cloudflare
// connected to the api Worker. Every decision is a pure function in workers-builds.ts
// (read its header for the steps); this file only runs them: wrangler, the Cloudflare
// API, the web build and the smoke check.
//
// Run under Node via tsx, never Bun. Secret values are never printed or passed on a
// command line: they go to wrangler in a 0600 temp file that is deleted afterwards.
//
// DIREWORK_DEPLOY_DRY_RUN=1 bundles both Workers with `wrangler deploy --dry-run` and
// touches nothing remote (no API calls, migrations or secret listing; subdomain
// "example"). verify.yml runs it with DIREWORK_DEPLOY_SKIP_WEB_BUILD=1 over the web bundle
// it already built, which proves the root wrangler.jsonc parses and both Workers bundle
// on this path.
import { type SpawnSyncOptions, execSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { COMPATIBILITY_DATE, type DeployEnvironment, resolveBuildId } from "./deploy-config";
import { OWNER_TOKEN_SCRUB_SQL } from "./post-deploy";
import { runSmokeCheck } from "./smoke";
import {
  MIGRATION_FAILURE_HINT,
  apiVarArgs,
  buildIdFor,
  buttonEnvironmentErrors,
  childEnv,
  cloudflareCredentials,
  d1DatabaseListed,
  deploySummary,
  expectedShaFor,
  generateSecret,
  isDryRun,
  isMissingWorkerError,
  isWorkersBuildsRun,
  migrationOrder,
  needsSubdomain,
  parseSecretNames,
  parseWorkersDevSubdomain,
  planSecrets,
  readRootConfig,
  resolveOrigins,
  singleAccountId,
  skipsWebBuild,
  subdomainFrom,
  webVarArgs,
  webWorkerConfig,
  workerNames,
} from "./workers-builds";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webDir = path.join(repoRoot, "apps/web");
const rootConfigPath = path.join(repoRoot, "wrangler.jsonc");
// The repo's own wrangler (the one smoke-worker.mjs and bundle-budget.ts run), never npx.
const wrangler = path.join(webDir, "node_modules/.bin/wrangler");

class DeployError extends Error {}

/** Run a command with inherited output; throw when it fails. */
function run(command: string, args: string[], options: SpawnSyncOptions, what: string): void {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) {
    throw new DeployError(`${what} failed (exit ${result.status ?? result.signal}).`);
  }
}

/** Run wrangler and return its stdout and all its output, whatever its exit status. */
function capture(args: string[], env: DeployEnvironment) {
  const result = spawnSync(wrangler, args, { cwd: repoRoot, env, encoding: "utf8" });
  const stdout = result.stdout ?? "";
  return { status: result.status, stdout, output: `${stdout}${result.stderr ?? ""}` };
}

/** GET a Cloudflare API path. The body is never echoed: errors carry the status only. */
async function cloudflareGet(apiPath: string, token: string): Promise<unknown> {
  const res = await fetch(`https://api.cloudflare.com/client/v4${apiPath}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok)
    throw new Error(`Cloudflare API ${apiPath.split("?")[0]} answered HTTP ${res.status}`);
  return res.json();
}

async function resolveAccountId(creds: { token?: string; accountId?: string }) {
  if (creds.accountId) return creds.accountId;
  if (!creds.token) return null;
  return singleAccountId(await cloudflareGet("/accounts", creds.token));
}

/** The workers.dev subdomain from the API, or null (the caller falls back to a deploy). */
async function lookupSubdomain(token: string | undefined, accountId: string | null) {
  if (!token || !accountId) {
    console.log("No API token or account id in the build environment to look the subdomain up.");
    return null;
  }
  try {
    return subdomainFrom(await cloudflareGet(`/accounts/${accountId}/workers/subdomain`, token));
  } catch (error) {
    console.log(`workers.dev subdomain lookup failed: ${(error as Error).message}`);
    return null;
  }
}

/** Whether the D1 database exists: true / false, or null when it can't be checked. */
async function databaseExists(token: string | undefined, accountId: string | null, name: string) {
  if (!token || !accountId) return null;
  try {
    const query = new URLSearchParams({ name }).toString();
    return d1DatabaseListed(
      await cloudflareGet(`/accounts/${accountId}/d1/database?${query}`, token),
      name,
    );
  } catch (error) {
    console.log(`D1 database lookup failed: ${(error as Error).message}`);
    return null;
  }
}

/** Secret NAMES on a Worker; null when the Worker does not exist yet. */
function listSecrets(workerName: string, env: DeployEnvironment): Set<string> | null {
  const { status, stdout, output } = capture(
    ["secret", "list", "--name", workerName, "--format", "json", "-c", rootConfigPath],
    env,
  );
  if (status === 0) return parseSecretNames(stdout);
  if (isMissingWorkerError(output)) return null;
  // The list holds names only, so its tail is safe to show.
  throw new DeployError(
    `wrangler secret list --name ${workerName} failed:\n${output.split("\n").slice(-15).join("\n")}`,
  );
}

function writeSecretsFile(dir: string, name: string, secrets: Record<string, string>) {
  if (Object.keys(secrets).length === 0) return [];
  const file = path.join(dir, `${name}.secrets.json`);
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  return ["--secrets-file", file];
}

function migrate(env: DeployEnvironment): void {
  console.log("Applying D1 migrations (wrangler d1 migrations apply DB --remote)…");
  const result = spawnSync(
    wrangler,
    ["d1", "migrations", "apply", "DB", "--remote", "-c", rootConfigPath],
    { cwd: repoRoot, env, stdio: "inherit" },
  );
  if (result.status !== 0) throw new DeployError(MIGRATION_FAILURE_HINT);
}

function gitSha(): string {
  try {
    return execSync("git rev-parse HEAD", { cwd: repoRoot }).toString().trim();
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  const env: DeployEnvironment = process.env;
  const dryRun = isDryRun(env);
  if (!dryRun && !isWorkersBuildsRun(env)) {
    throw new DeployError(
      "workers-builds-deploy.ts runs only under Workers Builds (WORKERS_CI=1) or as a dry run (DIREWORK_DEPLOY_DRY_RUN=1). Deploy with `bun run deploy` (Alchemy) everywhere else.",
    );
  }
  const envErrors = buttonEnvironmentErrors(env);
  if (envErrors.length > 0) {
    throw new DeployError(`Invalid build variables:\n- ${envErrors.join("\n- ")}`);
  }

  const { config, database } = readRootConfig(readFileSync(rootConfigPath, "utf8"));
  const names = workerNames(env, config.name);
  const apiEnv = childEnv(env, "api");
  const webEnv = childEnv(env, "web");
  const buildId = buildIdFor(env, resolveBuildId());
  console.log(
    `${dryRun ? "Dry run: " : ""}deploying api Worker "${names.api}" and web Worker "${names.web}" (build ${buildId}).`,
  );

  const creds = cloudflareCredentials(env, config.account_id);
  const accountId = dryRun ? null : await resolveAccountId(creds).catch(() => null);

  let subdomain: string | null = "";
  if (dryRun) subdomain = "example";
  else if (needsSubdomain(env)) subdomain = await lookupSubdomain(creds.token, accountId);
  else console.log("BETTER_AUTH_URL and DIREWORK_API_URL are set: using those origins.");

  const plan = planSecrets({
    apiSecrets: (dryRun ? null : listSecrets(names.api, apiEnv)) ?? new Set(),
    webSecrets: dryRun ? null : listSecrets(names.web, webEnv),
    // A dry run uploads nothing, so placeholders stand in for the deploy page's values.
    env: dryRun
      ? {
          ...env,
          TWITCH_CLIENT_ID: env.TWITCH_CLIENT_ID?.trim() || "dry-run-placeholder",
          TWITCH_CLIENT_SECRET: env.TWITCH_CLIENT_SECRET?.trim() || "dry-run-placeholder",
        }
      : env,
    apiName: names.api,
    webName: names.web,
    generate: () => generateSecret(randomBytes),
  });
  if (plan.errors.length > 0) throw new DeployError(plan.errors.join("\n"));
  if (plan.generated.length > 0) {
    console.log(`Generating ${plan.generated.join(" and ")} (first deploy).`);
  }

  const order = dryRun
    ? "migrate-first"
    : migrationOrder({
        databaseId: database.id,
        exists: database.id ? true : await databaseExists(creds.token, accountId, database.name),
      });

  const dir = mkdtempSync(path.join(tmpdir(), "dirework-workers-builds-"));
  try {
    const apiSecretsArgs = writeSecretsFile(dir, "api", plan.api);
    const webSecretsArgs = writeSecretsFile(dir, "web", plan.web);
    const dryRunArgs = (name: string) =>
      dryRun ? ["--dry-run", "--outdir", path.join(dir, `${name}-out`)] : [];
    // The api is the connected Worker: the build's own env, so wrangler's CI name pin
    // and tag check apply to it.
    const apiDeployArgs = (webOrigin?: string) => [
      "deploy",
      "-c",
      rootConfigPath,
      ...dryRunArgs("api"),
      ...apiSecretsArgs,
      ...apiVarArgs({ env, webOrigin, buildId }),
    ];

    const resolveAndBuildWeb = (workersDevSubdomain: string) => {
      const origins = resolveOrigins({ env, names, subdomain: workersDevSubdomain });
      if (origins.errors.length > 0) {
        throw new DeployError(`Invalid origins:\n- ${origins.errors.join("\n- ")}`);
      }
      console.log(`api origin ${origins.api}, web origin ${origins.web}`);

      if (skipsWebBuild(env)) {
        if (!existsSync(path.join(webDir, ".open-next/worker.js"))) {
          throw new DeployError(
            "DIREWORK_DEPLOY_SKIP_WEB_BUILD=1 but apps/web/.open-next has no build. Run `bun run build:worker` in apps/web first.",
          );
        }
        console.log("Reusing the existing apps/web/.open-next build.");
      } else {
        console.log(`Building the web Worker against ${origins.api}…`);
        run(
          "bun",
          ["run", "build:worker"],
          { cwd: webDir, env: childEnv(env, { webBuild: { apiOrigin: origins.api } }) },
          "The web build",
        );
      }
      return origins;
    };

    // Build first when the origins are known, so a failed build changes nothing live.
    if (subdomain) console.log(`workers.dev subdomain: ${subdomain}`);
    let origins = subdomain === null ? null : resolveAndBuildWeb(subdomain);

    if (!dryRun && order === "migrate-first") migrate(apiEnv);

    if (!origins) {
      console.log("Deploying the api once to read its workers.dev URL from wrangler…");
      const first = capture(apiDeployArgs(), apiEnv);
      console.log(first.output);
      if (first.status !== 0) throw new DeployError("The first api deploy failed.");
      subdomain = parseWorkersDevSubdomain(first.output, names.api);
      if (!subdomain) {
        throw new DeployError(
          `Could not find https://${names.api}.<subdomain>.workers.dev in wrangler's output. Set up a workers.dev subdomain (Workers & Pages → your subdomain), or set BETTER_AUTH_URL and DIREWORK_API_URL as build variables.`,
        );
      }
      console.log(`workers.dev subdomain from the deploy output: ${subdomain}`);
      origins = resolveAndBuildWeb(subdomain);
    }

    run(wrangler, apiDeployArgs(origins.web), { cwd: repoRoot, env: apiEnv }, "The api deploy");
    if (!dryRun && order === "deploy-first") migrate(apiEnv);

    const webConfigPath = path.join(dir, "web.wrangler.json");
    writeFileSync(
      webConfigPath,
      JSON.stringify(
        webWorkerConfig({ webDir, name: names.web, compatibilityDate: COMPATIBILITY_DATE }),
        null,
        2,
      ),
    );
    run(
      wrangler,
      [
        "deploy",
        "-c",
        webConfigPath,
        ...dryRunArgs("web"),
        ...webSecretsArgs,
        ...webVarArgs({ env, apiOrigin: origins.api, webOrigin: origins.web }),
      ],
      { cwd: webDir, env: webEnv },
      "The web deploy",
    );

    if (dryRun) {
      console.log("Dry run passed: both Workers bundle on the Deploy to Cloudflare path.");
      return;
    }

    // Both Workers are live: re-assert the owner-token scrub, as alchemy.run.ts does
    // after cutover (post-deploy.ts explains why).
    run(
      wrangler,
      ["d1", "execute", "DB", "--remote", "--command", OWNER_TOKEN_SCRUB_SQL, "-c", rootConfigPath],
      { cwd: repoRoot, env: apiEnv },
      "The post-deploy owner token scrub",
    );

    const { errors, notes } = await runSmokeCheck({
      apiUrl: origins.api,
      webUrl: origins.web,
      expectedSha: expectedShaFor(env, gitSha()),
    });
    if (errors.length > 0) {
      throw new DeployError(`Post-deploy smoke check failed:\n- ${errors.join("\n- ")}`);
    }
    console.log(`Post-deploy smoke check passed.${notes.map((note) => `\n- ${note}`).join("")}`);
    console.log(deploySummary(origins));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof DeployError ? error.message : error);
  process.exitCode = 1;
}
