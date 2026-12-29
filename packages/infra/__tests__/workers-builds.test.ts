import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildSmokeConfig,
  WEB_COMPATIBILITY_FLAGS,
} from "../../../apps/web/scripts/smoke-worker.mjs";
import { webDryRunConfig } from "../bundle-budget";
import { COMPATIBILITY_DATE, DEFAULT_DOCS_URL } from "../deploy-config";
import {
  CI_WORKER_PIN_VARS,
  DEFAULT_API_WORKER_NAME,
  MIGRATION_FAILURE_HINT,
  TWITCH_SECRETS,
  WRANGLER_OBSERVABILITY,
  WRANGLER_OUTPUT_FILE_VARS,
  apiVarArgs,
  buildIdFor,
  buttonEnvironmentErrors,
  childEnv,
  cloudflareCredentials,
  d1DatabaseListed,
  deployEntryFor,
  deploySummary,
  docsUrlFor,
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
  rootBuildCommand,
  singleAccountId,
  skipsWebBuild,
  subdomainFrom,
  webVarArgs,
  webWorkerConfig,
  workerNames,
  workersDevOrigin,
} from "../workers-builds";

const repoRoot = resolve(import.meta.dirname, "../../..");
const infraDir = resolve(repoRoot, "packages/infra");

/** `--var NAME:value` pairs as a map, to read the args the deploy passes. */
function varsOf(args: string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    expect(args[i]).toBe("--var");
    const [name, ...value] = (args[i + 1] ?? "").split(":");
    vars[name!] = value.join(":");
  }
  return vars;
}

describe("which deploy runs", () => {
  it("takes the button path only when Workers Builds says so", () => {
    expect(isWorkersBuildsRun({ WORKERS_CI: "1" })).toBe(true);
    expect(isWorkersBuildsRun({ WORKERS_CI: "true", CI: "true" })).toBe(false);
    expect(isWorkersBuildsRun({})).toBe(false);
  });

  it("routes `bun run deploy` to the wrangler deploy under Workers Builds, Alchemy elsewhere", () => {
    expect(deployEntryFor({ WORKERS_CI: "1" })).toBe("./workers-builds-deploy");
    expect(deployEntryFor({ CI: "true" })).toBe("./alchemy.run");
    // Both programs exist next to the router, and the router imports what it is told.
    for (const entry of ["./workers-builds-deploy", "./alchemy.run"]) {
      expect(existsSync(resolve(infraDir, `${entry}.ts`))).toBe(true);
    }
    expect(readFileSync(resolve(infraDir, "deploy.ts"), "utf8")).toContain(
      "await import(deployEntryFor(process.env));",
    );
  });

  it("reads the dry-run switches only from their exact value", () => {
    expect(isDryRun({ DIREWORK_DEPLOY_DRY_RUN: "1" })).toBe(true);
    expect(isDryRun({ DIREWORK_DEPLOY_DRY_RUN: "true" })).toBe(false);
    expect(skipsWebBuild({ DIREWORK_DEPLOY_SKIP_WEB_BUILD: "1" })).toBe(true);
    expect(skipsWebBuild({})).toBe(false);
  });
});

describe("the root build", () => {
  it("is turbo with the caller's arguments everywhere but Workers Builds", () => {
    expect(rootBuildCommand({}, ["--filter=!web"])).toEqual({
      command: "turbo",
      args: ["run", "build", "--filter=!web"],
    });
    expect(rootBuildCommand({ WORKERS_CI: "1" }, ["--filter=!web"])).toHaveProperty("skip");
  });

  it("exits 0 without building under Workers Builds", () => {
    const result = spawnSync("bun", ["packages/infra/root-build.ts"], {
      cwd: repoRoot,
      env: { ...process.env, WORKERS_CI: "1" },
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Workers Builds");
    expect(result.stdout).not.toMatch(/turbo|Tasks:/);
  });
});

describe("worker names and origins", () => {
  it("names the web Worker after the connected api Worker", () => {
    expect(workerNames({})).toEqual({ api: DEFAULT_API_WORKER_NAME, web: "dirework" });
    expect(workerNames({ WRANGLER_CI_OVERRIDE_NAME: "stream-api" })).toEqual({
      api: "stream-api",
      web: "stream",
    });
    expect(workerNames({ WRANGLER_CI_OVERRIDE_NAME: "mine" })).toEqual({
      api: "mine",
      web: "mine-web",
    });
    expect(workerNames({ WRANGLER_CI_OVERRIDE_NAME: " " }, "from-config-api").api).toBe(
      "from-config-api",
    );
  });

  it("derives both workers.dev origins from the subdomain", () => {
    const names = workerNames({});
    expect(resolveOrigins({ env: {}, names, subdomain: "wolf" })).toEqual({
      api: workersDevOrigin("dirework-api", "wolf"),
      web: workersDevOrigin("dirework", "wolf"),
      errors: [],
    });
    expect(workersDevOrigin("dirework", "wolf")).toBe("https://dirework.wolf.workers.dev");
  });

  it("takes custom-domain origins from build variables, validated", () => {
    const names = workerNames({});
    const env = {
      BETTER_AUTH_URL: "https://stream.example.com",
      DIREWORK_API_URL: "https://api.stream.example.com",
    };
    expect(needsSubdomain(env)).toBe(false);
    expect(needsSubdomain({ BETTER_AUTH_URL: env.BETTER_AUTH_URL })).toBe(true);
    expect(resolveOrigins({ env, names, subdomain: "" })).toEqual({
      api: env.DIREWORK_API_URL,
      web: env.BETTER_AUTH_URL,
      errors: [],
    });

    const bad = resolveOrigins({
      env: { BETTER_AUTH_URL: "http://stream.example.com/", DIREWORK_API_URL: "nope" },
      names,
      subdomain: "wolf",
    });
    expect(bad.errors.join("\n")).toMatch(/BETTER_AUTH_URL \(web origin\) must use https/);
    expect(bad.errors.join("\n")).toMatch(/BETTER_AUTH_URL \(web origin\) must be an origin only/);
    expect(bad.errors.join("\n")).toMatch(/DIREWORK_API_URL \(api origin\) must be a valid/);

    const same = resolveOrigins({
      env: { BETTER_AUTH_URL: "https://a.example.com", DIREWORK_API_URL: "https://a.example.com" },
      names,
      subdomain: "",
    });
    expect(same.errors).toContain("The api and web origins must differ");
  });

  it("reads the subdomain from the api deploy's output, colored or not", () => {
    const output =
      "Uploaded dirework-api (3.1 sec)\nDeployed dirework-api triggers (0.4 sec)\n  \u001b[36mhttps://dirework-api.Wolf-Den.workers.dev\u001b[39m\nCurrent Version ID: x";
    expect(parseWorkersDevSubdomain(output, "dirework-api")).toBe("wolf-den");
    // Another Worker's URL (or a look-alike name) is not ours.
    expect(parseWorkersDevSubdomain("https://dirework.wolf.workers.dev", "dirework-api")).toBe(
      null,
    );
    expect(parseWorkersDevSubdomain("https://dirework-apiX.wolf.workers.dev", "dirework-api")).toBe(
      null,
    );
    expect(parseWorkersDevSubdomain("https://a.b.workers.dev", "a.b")).toBe(null);
  });
});

describe("Cloudflare API answers", () => {
  it("reads the token and account under either name, preferring the documented one", () => {
    expect(
      cloudflareCredentials({
        CLOUDFLARE_API_TOKEN: "new",
        CF_API_TOKEN: "old",
        CLOUDFLARE_ACCOUNT_ID: "a1",
        CF_ACCOUNT_ID: "a2",
      }),
    ).toEqual({ token: "new", accountId: "a1" });
    expect(cloudflareCredentials({ CF_API_TOKEN: "old", CF_ACCOUNT_ID: "a2" })).toEqual({
      token: "old",
      accountId: "a2",
    });
    expect(cloudflareCredentials({}, "from-config")).toEqual({
      token: undefined,
      accountId: "from-config",
    });
    expect(cloudflareCredentials({ CLOUDFLARE_API_TOKEN: " " })).toEqual({
      token: undefined,
      accountId: undefined,
    });
  });

  it("picks the account only when the token sees exactly one", () => {
    const id = "0123456789abcdef0123456789abcdef";
    expect(singleAccountId({ success: true, result: [{ id, name: "Me" }] })).toBe(id);
    expect(singleAccountId({ success: true, result: [{ id }, { id }] })).toBe(null);
    expect(singleAccountId({ success: true, result: [{ id: "not-an-id" }] })).toBe(null);
    expect(singleAccountId({ success: false, result: [{ id }] })).toBe(null);
    expect(singleAccountId(null)).toBe(null);
  });

  it("reads the workers.dev subdomain", () => {
    expect(subdomainFrom({ success: true, result: { subdomain: "Wolf" } })).toBe("wolf");
    expect(subdomainFrom({ success: true, result: { subdomain: "" } })).toBe(null);
    expect(subdomainFrom({ success: true, result: null })).toBe(null);
    expect(subdomainFrom("<html>")).toBe(null);
  });

  it("finds the database by exact name", () => {
    const listed = { success: true, result: [{ uuid: "u", name: "dirework-db" }] };
    expect(d1DatabaseListed(listed, "dirework-db")).toBe(true);
    expect(d1DatabaseListed(listed, "dirework")).toBe(false);
    expect(d1DatabaseListed({ success: true, result: [] }, "dirework-db")).toBe(false);
    expect(d1DatabaseListed({ success: false }, "dirework-db")).toBe(false);
  });
});

describe("migration order", () => {
  it("migrates before the api deploy unless the database does not exist yet", () => {
    expect(migrationOrder({ databaseId: "uuid", exists: false })).toBe("migrate-first");
    expect(migrationOrder({ exists: true })).toBe("migrate-first");
    expect(migrationOrder({ exists: null })).toBe("migrate-first");
    expect(migrationOrder({ databaseId: " ", exists: false })).toBe("deploy-first");
  });

  it("says what to fix when migrations fail", () => {
    expect(MIGRATION_FAILURE_HINT).toContain("D1 Edit");
    expect(MIGRATION_FAILURE_HINT).toContain("DB");
  });
});

describe("secrets", () => {
  const twitch = { TWITCH_CLIENT_ID: "id", TWITCH_CLIENT_SECRET: "secret" };
  let counter = 0;
  const generate = () => `generated-${++counter}`;

  it("reads secret names from wrangler secret list, banner or not", () => {
    const output =
      ' ⛅️ wrangler 4.158.0\n[\n  { "name": "BETTER_AUTH_SECRET", "type": "secret_text" },\n  { "name": "PROXY_SECRET", "type": "secret_text" }\n]\n';
    expect([...parseSecretNames(output)]).toEqual(["BETTER_AUTH_SECRET", "PROXY_SECRET"]);
    expect(parseSecretNames("[]").size).toBe(0);
    expect(() => parseSecretNames("✘ [ERROR] Authentication error")).toThrow(/no JSON list/);
    expect(() => parseSecretNames("[\n  { not json")).toThrow(/no JSON list/);
    expect(() => parseSecretNames('{ "name": "X" }')).toThrow(/no JSON list/);
    expect([
      ...parseSecretNames('\u001b[33m▲ [WARNING]\u001b[0m x\n[{ "name": "A" }, { "type": 1 }]'),
    ]).toEqual(["A"]);
  });

  it("treats only a missing Worker as having no secrets", () => {
    expect(
      isMissingWorkerError(
        '✘ [ERROR] Worker "dirework" not found.\n\nIf this is a new Worker, run `wrangler deploy` first',
      ),
    ).toBe(true);
    expect(isMissingWorkerError("This Worker does not exist on your account. [code: 10007]")).toBe(
      true,
    );
    expect(isMissingWorkerError("✘ [ERROR] Authentication error [code: 10000]")).toBe(false);
  });

  it("generates 32 random bytes as base64url", () => {
    const secret = generateSecret((size) => new Uint8Array(size).fill(255));
    expect(secret).toBe(Buffer.alloc(32, 255).toString("base64url"));
    expect(secret.length).toBeGreaterThanOrEqual(32);
  });

  it("on a first deploy generates both secrets, shares PROXY_SECRET, and takes Twitch from the build", () => {
    const plan = planSecrets({
      apiSecrets: new Set(),
      webSecrets: null,
      env: twitch,
      apiName: "dirework-api",
      webName: "dirework",
      generate,
    });
    expect(plan.errors).toEqual([]);
    expect(plan.generated).toEqual(["BETTER_AUTH_SECRET", "PROXY_SECRET"]);
    expect(plan.api.PROXY_SECRET).toBeTruthy();
    expect(plan.web).toEqual({ PROXY_SECRET: plan.api.PROXY_SECRET });
    expect(plan.api.BETTER_AUTH_SECRET).not.toBe(plan.api.PROXY_SECRET);
    expect(plan.api.TWITCH_CLIENT_ID).toBe("id");
    expect(plan.api.TWITCH_CLIENT_SECRET).toBe("secret");
  });

  it("uploads nothing once every secret is in place", () => {
    const plan = planSecrets({
      apiSecrets: new Set(["BETTER_AUTH_SECRET", "PROXY_SECRET", ...TWITCH_SECRETS]),
      webSecrets: new Set(["PROXY_SECRET"]),
      env: twitch,
      apiName: "dirework-api",
      webName: "dirework",
      generate,
    });
    expect(plan).toEqual({ api: {}, web: {}, generated: [], errors: [] });
  });

  it.each([
    ["the web Worker does not exist yet", ["PROXY_SECRET"], null],
    ["the api Worker lacks it", [], new Set(["PROXY_SECRET"])],
  ])("re-keys PROXY_SECRET on both Workers when %s", (_case, apiExtra, webSecrets) => {
    const plan = planSecrets({
      apiSecrets: new Set(["BETTER_AUTH_SECRET", ...apiExtra, ...TWITCH_SECRETS]),
      webSecrets,
      env: {},
      apiName: "dirework-api",
      webName: "dirework",
      generate,
    });
    expect(plan.generated).toEqual(["PROXY_SECRET"]);
    expect(Object.keys(plan.api)).toEqual(["PROXY_SECRET"]);
    expect(plan.web.PROXY_SECRET).toBe(plan.api.PROXY_SECRET);
  });

  it.each([
    ["no secrets", []],
    ["only another app's secrets", ["STRIPE_KEY"]],
  ])("refuses to replace an existing web Worker that holds %s", (_case, webSecrets) => {
    const plan = planSecrets({
      apiSecrets: new Set(),
      webSecrets: new Set(webSecrets),
      env: twitch,
      apiName: "blog-api",
      webName: "blog",
      generate,
    });
    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0]).toContain("A Worker named blog already exists");
    expect(plan).toMatchObject({ api: {}, web: {}, generated: [] });
  });

  it("fails with where to set the Twitch pair when neither the Worker nor the build has it", () => {
    const plan = planSecrets({
      apiSecrets: new Set(["BETTER_AUTH_SECRET", "PROXY_SECRET", "TWITCH_CLIENT_ID"]),
      webSecrets: new Set(["PROXY_SECRET"]),
      env: { TWITCH_CLIENT_SECRET: "  " },
      apiName: "stream-api",
      webName: "stream",
      generate,
    });
    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0]).toMatch(/^TWITCH_CLIENT_SECRET is not set\./);
    expect(plan.errors[0]).toContain("stream-api → Settings → Variables and Secrets");
  });
});

describe("vars", () => {
  it("rejects non-https optional pages and the dev-login flags, by name only", () => {
    expect(buttonEnvironmentErrors({ DOCS_URL: "https://docs.example.com" })).toEqual([]);
    const errors = buttonEnvironmentErrors({
      DOCS_URL: "http://docs.example.com",
      PRIVACY_POLICY_URL: "not a url",
      TERMS_OF_SERVICE_URL: "https://user:pass@example.com/terms",
      NEXT_PUBLIC_DEV_LOGIN: "true",
    });
    expect(errors).toEqual([
      "DOCS_URL must use https in production",
      "PRIVACY_POLICY_URL must be a valid absolute URL when set",
      "TERMS_OF_SERVICE_URL must not include URL credentials",
      "development login flags must be unset for production deploys",
    ]);
    expect(buttonEnvironmentErrors({ DEV_LOGIN: "true" })).toHaveLength(1);
  });

  it("gives the api Worker Alchemy's vars, with DEV_LOGIN always off and no secrets", () => {
    const args = apiVarArgs({
      env: { PRIVACY_POLICY_URL: "https://example.com/privacy", PROXY_SECRET: "x".repeat(32) },
      webOrigin: "https://dirework.wolf.workers.dev",
      buildId: "abc1234",
    });
    expect(varsOf(args)).toEqual({
      BETTER_AUTH_URL: "https://dirework.wolf.workers.dev",
      CORS_ORIGIN: "https://dirework.wolf.workers.dev",
      BUILD_ID: "abc1234",
      DOCS_URL: DEFAULT_DOCS_URL,
      DEV_LOGIN: "false",
    });
    // A dev flag in the build env never reaches the Worker as anything but "false".
    expect(varsOf(apiVarArgs({ env: { DEV_LOGIN: "true" }, buildId: "b" })).DEV_LOGIN).toBe(
      "false",
    );
  });

  it("leaves the web origin vars off the deploy that only discovers the subdomain", () => {
    const vars = varsOf(apiVarArgs({ env: {}, buildId: "abc1234" }));
    expect(vars).not.toHaveProperty("BETTER_AUTH_URL");
    expect(vars).not.toHaveProperty("CORS_ORIGIN");
    expect(vars.DEV_LOGIN).toBe("false");
  });

  it("gives the web Worker its runtime vars, with PROXY_SECRET left to the secrets file", () => {
    const env = {
      DOCS_URL: " https://docs.example.com ",
      TERMS_OF_SERVICE_URL: "https://example.com/terms",
      PROXY_SECRET: "x".repeat(32),
      BETTER_AUTH_SECRET: "y".repeat(32),
    };
    const vars = varsOf(
      webVarArgs({
        env,
        apiOrigin: "https://dirework-api.wolf.workers.dev",
        webOrigin: "https://dirework.wolf.workers.dev",
      }),
    );
    expect(vars).toEqual({
      NEXT_PUBLIC_SERVER_URL: "https://dirework-api.wolf.workers.dev",
      BETTER_AUTH_URL: "https://dirework.wolf.workers.dev",
      DOCS_URL: "https://docs.example.com",
      // An unset legal page is sent empty: with keep_vars, leaving it out would keep the URL
      // an earlier deploy set, and the footer would keep linking it.
      PRIVACY_POLICY_URL: "",
      TERMS_OF_SERVICE_URL: "https://example.com/terms",
    });
    expect(docsUrlFor({})).toBe(DEFAULT_DOCS_URL);
  });

  it("never passes a secret on the command line", () => {
    const env = { BETTER_AUTH_SECRET: "b".repeat(32), PROXY_SECRET: "p".repeat(32) };
    const all = [
      ...apiVarArgs({ env, webOrigin: "https://w.example.com", buildId: "b" }),
      ...webVarArgs({
        env,
        apiOrigin: "https://a.example.com",
        webOrigin: "https://w.example.com",
      }),
    ].join(" ");
    for (const name of ["BETTER_AUTH_SECRET", "PROXY_SECRET", ...TWITCH_SECRETS]) {
      expect(all).not.toContain(name);
    }
  });
});

describe("child environments", () => {
  const build = {
    WORKERS_CI: "1",
    CLOUDFLARE_API_TOKEN: "token",
    WRANGLER_CI_OVERRIDE_NAME: "dirework-api",
    WRANGLER_CI_MATCH_TAG: "tag",
    WRANGLER_OUTPUT_FILE_PATH: "/tmp/out.ndjson",
    WRANGLER_OUTPUT_FILE_DIRECTORY: "/tmp",
    SKIP_ENV_VALIDATION: "true",
    NEXT_PUBLIC_DEV_LOGIN: "true",
  };

  it("leaves the api's wrangler calls pinned to the connected Worker", () => {
    expect(childEnv(build, "api")).toEqual({ ...build, WRANGLER_SEND_METRICS: "false" });
  });

  it("unpins the web Worker's calls and removes nothing else", () => {
    const web = childEnv(build, "web");
    for (const name of [...CI_WORKER_PIN_VARS, ...WRANGLER_OUTPUT_FILE_VARS]) {
      expect(web).not.toHaveProperty(name);
    }
    expect(web).toEqual({
      WORKERS_CI: "1",
      CLOUDFLARE_API_TOKEN: "token",
      SKIP_ENV_VALIDATION: "true",
      NEXT_PUBLIC_DEV_LOGIN: "true",
      WRANGLER_SEND_METRICS: "false",
    });
    // The caller's env is never mutated.
    expect(build.WRANGLER_CI_MATCH_TAG).toBe("tag");
  });

  it("builds the web app with validation on, the api origin baked in and dev login off", () => {
    const env = childEnv(build, {
      webBuild: { apiOrigin: "https://dirework-api.wolf.workers.dev" },
    });
    expect(env).not.toHaveProperty("SKIP_ENV_VALIDATION");
    expect(env.NEXT_PUBLIC_SERVER_URL).toBe("https://dirework-api.wolf.workers.dev");
    expect(env.NEXT_PUBLIC_DEV_LOGIN).toBe("");
    expect(env).not.toHaveProperty("WRANGLER_CI_OVERRIDE_NAME");
    expect(env.CLOUDFLARE_API_TOKEN).toBe("token");
  });
});

describe("the web Worker's wrangler config", () => {
  const webDir = resolve(repoRoot, "apps/web");
  const config = webWorkerConfig({
    webDir,
    name: "dirework",
    compatibilityDate: COMPATIBILITY_DATE,
  });
  const program = readFileSync(resolve(infraDir, "alchemy.run.ts"), "utf8");

  it("runs the same bundle, assets and flags the smoke check and the budget measure", () => {
    const smoke = buildSmokeConfig({ webDir, compatibilityDate: COMPATIBILITY_DATE });
    const budget = webDryRunConfig({ webDir, compatibilityDate: COMPATIBILITY_DATE });
    for (const key of ["main", "compatibility_date", "assets", "keep_names"] as const) {
      expect(config[key]).toEqual(smoke[key]);
    }
    expect(config.compatibility_flags).toEqual(WEB_COMPATIBILITY_FLAGS);
    expect(config.minify).toBe(budget.minify);
    // Placeholder vars stay in the smoke run; the deploy passes the real ones with --var.
    expect(config).not.toHaveProperty("vars");
    expect(config.name).toBe("dirework");
  });

  it("matches Alchemy's Nextjs settings: minified, workers.dev on, previews off, logs redacted", () => {
    expect(program).toContain("bundle: {\n    minify: true,\n  },");
    expect(config.minify).toBe(true);
    expect(config.keep_names).toBe(false);
    expect(config.workers_dev).toBe(true);
    expect(config.preview_urls).toBe(false);
    expect(config.keep_vars).toBe(true);
    expect(config.observability).toEqual(WRANGLER_OBSERVABILITY);
  });
});

describe("build id, smoke sha and the root config", () => {
  it("uses git's short sha, else the Workers Builds commit", () => {
    expect(buildIdFor({ WORKERS_CI_COMMIT_SHA: "f".repeat(40) }, "abc1234")).toBe("abc1234");
    expect(buildIdFor({ WORKERS_CI_COMMIT_SHA: "0123456789abcdef" }, "dev")).toBe("0123456");
    expect(buildIdFor({}, "")).toBe("dev");
    expect(expectedShaFor({ WORKERS_CI_COMMIT_SHA: "a".repeat(40) }, "b".repeat(40))).toBe(
      "a".repeat(40),
    );
    expect(expectedShaFor({}, `${"b".repeat(40)}\n`)).toBe("b".repeat(40));
  });

  it("reads the Worker name, account and DB binding, and refuses a config without them", () => {
    const source = `{
      // the button may add these
      "name": "dirework-api", "account_id": "acc",
      "d1_databases": [
        { "binding": "OTHER", "database_name": "x" },
        { "binding": "DB", "database_name": "dirework-db", "database_id": "uuid" }
      ]
    }`;
    const { config, database } = readRootConfig(source);
    expect(config.account_id).toBe("acc");
    expect(database).toEqual({ name: "dirework-db", id: "uuid" });
    expect(() => readRootConfig('{ "name": "x", "d1_databases": [] }')).toThrow(/bind a D1/);
    expect(() => readRootConfig('{ "d1_databases": [] }')).toThrow(/name the Worker/);
  });

  it("ends with the web URL to claim and both Twitch redirect URLs", () => {
    const summary = deploySummary({
      api: "https://dirework-api.wolf.workers.dev",
      web: "https://dirework.wolf.workers.dev",
    });
    expect(summary).toContain("https://dirework.wolf.workers.dev/api/auth/callback/twitch");
    expect(summary).toContain("https://dirework.wolf.workers.dev/api/bot/callback/twitch");
    expect(summary).toMatch(/Claim with Twitch/);
    expect(summary).toContain("https://dirework-api.wolf.workers.dev");
  });
});
