// `bun run deploy` (packages/infra `deploy` script) lands here. Under Workers Builds
// (WORKERS_CI=1, the Deploy to Cloudflare button's build) it runs the wrangler deploy
// in workers-builds-deploy.ts, since that build has none of Alchemy's state, password or
// secrets. Everywhere else it runs the Alchemy program, exactly as before. deploy.yml
// calls alchemy.run.ts directly and never comes through here.
//
// Node via tsx, never Bun: Bun segfaults executing the Alchemy program.
import { deployEntryFor } from "./workers-builds";

await import(deployEntryFor(process.env));
