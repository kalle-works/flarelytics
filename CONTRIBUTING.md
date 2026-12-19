# Contributing to Flarelytics

Questions and ideas are welcome in [GitHub Discussions](https://github.com/kalle-works/flarelytics/discussions). Bugs go in [issues](https://github.com/kalle-works/flarelytics/issues). For security problems, see [SECURITY.md](SECURITY.md).

## Setup

```bash
git clone https://github.com/kalle-works/flarelytics.git
cd flarelytics
npm install
npm run dev
```

You need Node.js 24 (pinned in `.nvmrc`, run `nvm use`; the minimum is 22.23.4) and a Cloudflare account for worker work. `npm run dev` starts the worker with `wrangler dev` and the dashboard dev server.

The worker's `wrangler.toml` is gitignored. Builds read it, so create it from the example before building or running checks:

```bash
cp packages/worker/wrangler.toml.example packages/worker/wrangler.toml
```

### Signing in to the local dashboard

Give the worker its local settings:

```bash
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
```

`.dev.vars` sets `DASHBOARD_URL=http://localhost:4321`, `SESSION_SECRET` and `QUERY_API_KEY` for `wrangler dev`. The worker only trusts and redirects to the dashboard named in `DASHBOARD_URL`; without it, sign-in answers 503. The dashboard dev server talks to `http://localhost:8787` unless you set `PUBLIC_API_BASE` (in dev mode `?worker=http://localhost:8787` also works); sign in with the key from `.dev.vars`.

## Checks

```bash
npm run check     # turbo: typecheck, test and build in every package. CI runs this.
```

`npm run check` builds the dashboard with `PUBLIC_API_BASE=same-origin` unless you set `PUBLIC_API_BASE` yourself. A plain `npm run build` of the dashboard fails without it.

Per package, from its directory: `npx tsc --noEmit` (or `npm run typecheck`) and `npx vitest run`. The dashboard and landing packages typecheck with `astro check`.

Add tests for behaviour that must not break, and make sure a new test fails when you remove the behaviour it guards. Don't add a test that another test already covers.

## Project structure

```
packages/
  worker/              CF Worker: tracking endpoint + query API
  tracker/             Client-side tracking script (under 2KB gzipped)
  create-flarelytics/  CLI that deploys the worker to a Cloudflare account
  dashboard/           Astro static site: analytics dashboard
  email-reports/       CF Worker cron: weekly email digests
  landing/             Astro static site: flarelytics.dev and docs
```

## Making changes

1. Branch from `main`.
2. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `feat(scope):`, `fix(scope):`, `docs(scope):`, `chore(scope):`, `refactor(scope):`, `test(scope):`.
3. Run `npm run check`.
4. Open a pull request against `main`. CI must pass before it can merge.

Commit messages drive releases. release-please reads them on `main` and opens one combined release PR for the tracker, the worker and `create-flarelytics`, and writes each package's `CHANGELOG.md`. `fix:` makes a patch release, `feat:` a minor one, and a `BREAKING CHANGE:` footer a major one. Don't edit versions or changelogs by hand.

```
feat(worker): add a new query template
fix(tracker): handle missing referrer
docs(readme): document the dashboard deploy
```

Dependabot opens weekly dependency updates; review them like any other PR.

## Code style

- TypeScript everywhere. Code, comments, log lines and error messages are in English.
- The tracker has no runtime dependencies and stays under 2KB gzipped.
- Worker queries are Analytics Engine SQL. Every query must filter on `blob10` (the site). Test them with `wrangler dev`.
- Documentation is direct and code-first. If you change a query, a period, an endpoint or a setup step, update the README, the landing docs and `CLAUDE.md` or the topic file in `.claude/rules/` that holds the detail (indexed at the end of `CLAUDE.md`) in the same PR. A test in `packages/landing` fails when the documented query names or periods drift from the worker.
- The dashboard is vanilla TypeScript inside Astro, with no UI framework. Follow `DESIGN.md` for anything visual.

## Reporting bugs

Open an issue with what you expected, what happened, the steps to reproduce, and the worker version, browser and OS if relevant.
