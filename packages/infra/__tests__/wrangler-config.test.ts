import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { COMPATIBILITY_DATE } from "../deploy-config";
import {
  DEFAULT_API_WORKER_NAME,
  TWITCH_SECRETS,
  WRANGLER_OBSERVABILITY,
  readRootConfig,
  stripJsonComments,
} from "../workers-builds";

const repoRoot = resolve(import.meta.dirname, "../../..");
const read = (file: string) => readFileSync(`${repoRoot}/${file}`, "utf8");

const rootConfigSource = read("wrangler.jsonc");
const rootConfig = JSON.parse(stripJsonComments(rootConfigSource)) as Record<string, unknown>;
const program = read("packages/infra/alchemy.run.ts");

/** The rate limits alchemy.run.ts defines, by binding name, read from its source. */
function alchemyRateLimits() {
  const base = Number(/const rlBase = (\d+);/.exec(program)?.[1]);
  const byVariable = new Map(
    [
      ...program.matchAll(
        /const (\w+) = RateLimit\(\{[^}]*?namespace_id: rlBase \+ (\d+),\s*simple: \{ limit: (\d+), period: (\d+) \}/g,
      ),
    ].map(([, variable, offset, limit, period]) => [
      variable,
      { namespace_id: String(base + Number(offset)), limit: Number(limit), period: Number(period) },
    ]),
  );
  const bindings = /const rateLimitBindings = \{([^}]+)\}/.exec(program)?.[1] ?? "";
  return [...bindings.matchAll(/(RL_\w+): (\w+)/g)].map(([, name, variable]) => ({
    name,
    ...byVariable.get(variable!),
  }));
}

describe("root wrangler.jsonc (the Deploy to Cloudflare button's api Worker)", () => {
  it("parses as JSONC and binds the database the deploy reads", () => {
    const { config, database } = readRootConfig(rootConfigSource);
    expect(config.name).toBe(DEFAULT_API_WORKER_NAME);
    // Upstream has no id; the button writes one into a copy's file (any string is fine).
    expect(database.name).toBe("dirework-db");
    expect(database.id === undefined || typeof database.id === "string").toBe(true);
  });

  it("describes the same api Worker alchemy.run.ts deploys", () => {
    expect(program).toContain(`name: "${DEFAULT_API_WORKER_NAME}",`);
    expect(rootConfig.main).toBe("apps/server/src/index.ts");
    expect(program).toContain('cwd: "../../apps/server",\n  entrypoint: "src/index.ts",');
    expect(rootConfig.compatibility_date).toBe(COMPATIBILITY_DATE);
    // Alchemy's `compatibility: "node"` is the nodejs_compat flag.
    expect(program).toContain('compatibility: "node",');
    expect(rootConfig.compatibility_flags).toEqual(["nodejs_compat"]);
    expect(rootConfig.workers_dev).toBe(true);
    expect(rootConfig.preview_urls).toBe(false);
    expect(program.match(/previewSubdomains: false,/g)).toHaveLength(2);
    expect(rootConfig.keep_vars).toBe(true);
  });

  it("keeps invocation logs and traces off, like both Alchemy Workers", () => {
    expect(rootConfig.observability).toEqual(WRANGLER_OBSERVABILITY);
    expect(program).toContain(
      "const observability = {\n  enabled: true,\n  logs: { enabled: true, invocationLogs: false },\n  traces: { enabled: false },\n};",
    );
  });

  it("binds the D1 database Alchemy creates, with the same migrations", () => {
    const d1 = rootConfig.d1_databases as Record<string, unknown>[];
    expect(d1).toHaveLength(1);
    const { database_id: _writtenByTheButton, ...binding } = d1[0]!;
    expect(binding).toEqual({
      binding: "DB",
      database_name: "dirework-db",
      migrations_dir: "packages/db/src/migrations",
    });
    expect(program).toContain(
      'name: "dirework-db",\n  migrationsDir: "../../packages/db/src/migrations",',
    );
    expect(existsSync(`${repoRoot}/packages/db/src/migrations`)).toBe(true);
  });

  it("binds the four rate limits with Alchemy's namespace ids, limits and periods", () => {
    const fromAlchemy = alchemyRateLimits();
    expect(fromAlchemy.map(({ name }) => name)).toEqual([
      "RL_AUTH",
      "RL_BOT",
      "RL_TOKEN",
      "RL_OVERLAY",
    ]);
    const fromWrangler = (
      rootConfig.ratelimits as {
        name: string;
        namespace_id: string;
        simple: { limit: number; period: number };
      }[]
    ).map(({ name, namespace_id, simple }) => ({ name, namespace_id, ...simple }));
    expect(fromWrangler).toEqual(fromAlchemy);
  });

  it("declares no vars (the deploy page would offer them as fields) and no environments", () => {
    expect(rootConfig).not.toHaveProperty("vars");
    expect(rootConfig).not.toHaveProperty("env");
    expect(stripJsonComments(rootConfigSource)).not.toMatch(/DEV_LOGIN/);
  });
});

describe("stripJsonComments", () => {
  it("drops line and block comments but never touches strings", () => {
    const source =
      '{\n  // a comment\n  "url": "https://example.com/a//b", /* inline */ "glob": "/* not a comment */",\n  "quote": "say \\"//hi\\""\n}';
    expect(JSON.parse(stripJsonComments(source))).toEqual({
      url: "https://example.com/a//b",
      glob: "/* not a comment */",
      quote: 'say "//hi"',
    });
  });
});

describe("Deploy to Cloudflare button prompts", () => {
  const devVars = read(".dev.vars.example");
  const keys = devVars
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
    .map((line) => line.split("=")[0]);

  it("asks for exactly the Twitch pair, blank (every line is a required secret)", () => {
    expect(keys).toEqual([...TWITCH_SECRETS]);
    for (const line of devVars.split("\n").filter((l) => l && !l.startsWith("#"))) {
      expect(line).toMatch(/^[A-Z_]+=$/);
    }
    // Generated by the deploy, or local dev only: never a prompt.
    expect(devVars).not.toMatch(/^(?:BETTER_AUTH_SECRET|PROXY_SECRET|DEV_LOGIN\w*)=/m);
  });

  it("is committed, while real .dev.vars files stay ignored", () => {
    const gitignore = read(".gitignore");
    expect(gitignore).toMatch(/^\.dev\.vars\*$/m);
    expect(gitignore).toMatch(/^!\.dev\.vars\.example$/m);
  });

  it("describes every prompted secret and the database, with no preview image key", () => {
    const rootPackage = JSON.parse(read("package.json")) as {
      cloudflare?: { bindings?: Record<string, { description?: string }> };
    };
    const bindings = rootPackage.cloudflare?.bindings ?? {};
    for (const name of [...keys, "DB"]) {
      expect(bindings[name!]?.description?.length).toBeGreaterThan(20);
    }
    // Every described binding is one the deploy page shows: a prompt, D1 or a rate limit.
    const rateLimits = (rootConfig.ratelimits as { name: string }[]).map(({ name }) => name);
    for (const name of Object.keys(bindings)) {
      expect([...keys, "DB", ...rateLimits]).toContain(name);
    }
    // An empty preview_image_url breaks the button (cloudflare/developer-platform#35).
    expect(JSON.stringify(rootPackage.cloudflare)).not.toContain("preview_image_url");
    expect(bindings.TWITCH_CLIENT_ID?.description).toContain("/api/auth/callback/twitch");
    expect(bindings.TWITCH_CLIENT_ID?.description).toContain("/api/bot/callback/twitch");
  });

  it("keeps the local-dev env template out of the repo root, where the button would read it", () => {
    expect(existsSync(`${repoRoot}/.env.example`)).toBe(false);
    const template = read("packages/infra/.env.example");
    expect(template).toContain("cp packages/infra/.env.example packages/infra/.env");
    expect(read("CONTRIBUTING.md")).toContain("cp packages/infra/.env.example packages/infra/.env");
  });
});
