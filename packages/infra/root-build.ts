// The repo root's `build` script (`bun packages/infra/root-build.ts`). Everywhere it
// runs `turbo run build` with the arguments it was given, like the script it replaced.
// Under Workers Builds it does nothing: the Deploy to Cloudflare page pre-fills `bun run
// build`, and `bun run deploy` builds and deploys both Workers itself
// (rootBuildCommand in workers-builds.ts explains why).
import { spawnSync } from "node:child_process";

import { rootBuildCommand } from "./workers-builds";

const plan = rootBuildCommand(process.env, process.argv.slice(2));
if ("skip" in plan) {
  console.log(plan.skip);
} else {
  const result = spawnSync(plan.command, plan.args, { stdio: "inherit" });
  if (result.error) {
    console.error(`Could not run ${plan.command}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
