# Security Policy

## Supported versions

Security fixes are applied to the latest commit on `main`. Older releases, forks, and private deployments are maintained by their operators and should be updated before reporting a problem as unresolved.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability or include secrets, bearer URLs, tokens, personal data, or exploit details in a public discussion.

Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/mrdemonwolf/dirework/security/advisories/new). Include:

- the affected route, component, or commit;
- impact and realistic attack conditions;
- minimal reproduction steps or a proof of concept;
- any suggested mitigation; and
- a safe way to contact you for follow-up.

The maintainers will acknowledge the report, reproduce and assess it, coordinate a fix, and publish details after affected operators have had a reasonable opportunity to update. Please avoid accessing data that is not yours or disrupting a live instance while testing.

## Web Content Security Policy

The web CSP in `apps/web/next.config.ts` keeps `'unsafe-inline'` in `script-src`
because Next.js emits inline bootstrap and RSC payload scripts, and
`apps/web/src/lib/theme-init.ts` runs before paint. Nonces would need a
per-request proxy or middleware on every render, adding Worker CPU on the free
tier; script hashes would change with each build. `script-src-attr 'none'`
already blocks inline event-handler attributes. Revisit this when Next.js/OpenNext
supports nonce or hash CSP without a per-request proxy, or if the app adds
user-generated HTML.

## Operator responsibilities

Each DireWork deployment is independently operated. Production operators should:

- sign in to claim the instance immediately after the first deploy finishes — until then the first Twitch account to sign in becomes the owner (recovery: the D1 reset in the deployment guide's "Recovering an instance someone else claimed");
- protect the Cloudflare and GitHub accounts with MFA and least-privilege access;
- use unique, randomly generated production secrets of at least 32 characters (on the Deploy to Cloudflare button path, the first build generates `BETTER_AUTH_SECRET` and `PROXY_SECRET` and stores them only as Worker secrets);
- keep `BETTER_AUTH_URL` and `CORS_ORIGIN` identical and HTTPS-only;
- enable branch protection for `main` (on the GitHub Actions path, require the Verify and CodeQL workflows before merging);
- enable GitHub secret scanning and push protection, and review any bypass alert;
- treat bot and overlay URLs as bearer credentials, never publish them, and regenerate them after suspected disclosure;
- keep one bot page open (only one joins chat at a time; a second copy stands by without connecting, but its check-in every 2 minutes still costs about 30 Worker requests an hour);
- review Cloudflare logs and configure retention or backups appropriate to their users; and
- apply dependency and DireWork updates promptly.

If a credential or bearer URL leaks, rotate it before investigating further. Rotate the Cloudflare API token and Twitch client secret at their providers, replace the deployment secrets (GitHub secrets on the GitHub Actions path; on the Deploy to Cloudflare button path, the `dirework-api` Worker's secrets under Settings → Variables and Secrets), regenerate bot and overlay tokens in DireWork, and redeploy. Resetting the bot page URL also revokes the Twitch chat token that page was given; the bot keeps working with a freshly issued one. If the dashboard reports that Twitch did not confirm the revocation, the old chat token stays usable until it expires on its own within a few hours. To end it immediately, sign in to Twitch as the bot account, remove DireWork under Settings > Connections (this kills every token Twitch issued to it), then reconnect the bot account in DireWork. Rotating `BETTER_AUTH_SECRET` invalidates existing sessions; `PROXY_SECRET` can be rotated at any time (both workers receive the new value in the same deploy). On the button path, rotate either one by deleting it (`BETTER_AUTH_SECRET` from `dirework-api`, `PROXY_SECRET` from both Workers) and retrying the latest build, which generates a new one: the build only ever creates a secret that is missing.

## Built-in abuse limits

DireWork brakes abuse without paid services: Cloudflare rate-limit bindings per concern
(a batched API request is charged to the strictest bucket among its procedures), a cap of
200 open tasks for the whole instance (checked inside the insert) on top of 20 per chat
viewer, a per-viewer command throttle in the bot page (6 commands per 30 seconds; never the
broadcaster or mods), and display sanitizing of viewer text (bidi overrides, invisible
characters, control characters and Zalgo stacks are removed before storage and again at
render). The limiter fails open if a binding is missing; the post-deploy smoke check
requires all of them.

## Pinned dependency remediations

The root dependency constraints keep transitive build tooling on patched releases when
parent packages still allow vulnerable versions. The infra test suite verifies that
`brace-expansion` resolves only to its fixed v2 and v5 lines and retains bounded output.
Single-version pins live in root `overrides`. `brace-expansion` and `path-to-regexp`
stay root `devDependencies` instead, because other parents need a different major
(`minimatch@10` needs `brace-expansion` 5.x, Wrangler needs `path-to-regexp` 6.x) and a
flat override would force them onto the pinned one.
Remove a pin once every parent dependency resolves an equivalent or newer fixed release.

## Development-tool advisory residuals

A raw `bun audit` currently also reports `GHSA-67mh-4wv8-2f99` through Drizzle Kit
and `GHSA-g7r4-m6w7-qqqr` through the documentation compiler. Both advisories concern
esbuild development-server behavior; those dependency paths are build-time only and are
not shipped in either production Worker. Never expose a local development server to an
untrusted network. Keep tracking upstream Drizzle Kit and Fumadocs releases and remove
this accepted residual as soon as their dependency graphs carry fixed esbuild versions.
The enforced audit still fails on every unmitigated high-severity advisory.
