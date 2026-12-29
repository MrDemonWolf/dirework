import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "lcov"],
      // The pure modules unit tests drive: deploy constants, the smoke assertions,
      // the post-cutover D1 housekeeping and the Deploy to Cloudflare button's
      // decisions. alchemy.run.ts, workers-builds-deploy.ts and the CLI entrypoints
      // talk to Cloudflare, so the deploy itself exercises them (verify.yml dry-runs
      // the button path).
      include: ["deploy-config.ts", "post-deploy.ts", "smoke.ts", "workers-builds.ts"],
      thresholds: { statements: 95, branches: 90, functions: 100, lines: 95 },
    },
  },
});
