import { defineConfig, devices } from "@playwright/test";

/**
 * The docs specs alone (`bun run e2e:docs`): 85-docs-a11y, 86-docs-search and 87-docs-export
 * over the docs site's static export, with no webServer. Each spec serves the export itself
 * (tests/docs-export.ts), so the api and web workers playwright.config.ts boots aren't needed,
 * and since the specs share no state they run in parallel. Build the export first (`bun run
 * build` in apps/fumadocs); a missing or stale one skips with that hint. DIREWORK_DOCS_OUT
 * points the specs at another export. verify.yml's docs job runs this config; playwright.config.ts
 * leaves these specs out.
 */
export default defineConfig({
  testDir: "./tests",
  testMatch: /\d+-docs-[\w-]+\.spec\.ts$/,
  outputDir: "./test-results/docs",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
