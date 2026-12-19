# Flarelytics

Privacy-first web analytics that runs entirely on Cloudflare. No cookies, no external dependencies, 5-minute setup.

**Website:** https://flarelytics.dev
**Repo:** https://github.com/kalle-works/flarelytics

## Tech Stack

- **Runtime:** Cloudflare Workers
- **Storage:** Cloudflare Analytics Engine (event data), KV (config/reports)
- **Dashboard:** Astro static site. Self-hosted (create-flarelytics): static assets of the worker, same origin. Hosted: Cloudflare Pages at app.flarelytics.dev
- **Tracker:** Vanilla JS (under 2KB gzipped)
- **Email Reports:** Cloudflare Worker cron + Euromail SDK
- **Monorepo:** npm workspaces + Turbo

## Architecture

```
packages/
├── worker/         # CF Worker: tracking endpoint + query API
├── dashboard/      # Astro static site: analytics dashboard
├── tracker/        # Lightweight client-side tracking script (@flarelytics/tracker)
├── create-flarelytics/ # CLI (`npm create flarelytics`): deploys the real worker to a CF account
├── email-reports/  # CF Worker cron: weekly/monthly email digests
└── landing/        # Astro static site: flarelytics.dev marketing + docs
```

`docs/archive/` holds the paused v1 migration plan. Releases: release-please (manifest mode) opens one combined PR for tracker, worker and create-flarelytics and writes `packages/*/CHANGELOG.md`; use Conventional Commits.

## Privacy

- No cookies
- No fingerprinting
- Daily-rotating, per-site visitor hash (HMAC-SHA256 of IP+UA+site+date, keyed by `VISITOR_SALT`, truncated to 64 bits) for unique visitor counts
- Hash resets every day — no cross-day tracking
- GDPR/CCPA compliant by architecture
- Bot filtering built-in
- Tracker skips sending on `localhost`/`127.0.0.1`/`[::1]`/`file:` by default (`data-allow-localhost` opts in), so local dev doesn't send test traffic into production

## Security invariants

Tenant isolation. Every Analytics Engine query filters on the site: `blob10` in
the legacy dataset, `blob2` in the v1 pilot datasets. An org may only add a
hostname it proves it controls (DNS). Session-authenticated routes keep the
authorization rule below; `/public-stats` (its site allowlist) and `/track`
(origin check or API key) have their own access checks.

- **Authorization:** `/query` normalizes `?site=` once to the bare host and
  needs it both in the active org's site list and in `site_owner:<bare host>`
  for that org. `GET /admin/sites` and `/api/auth/me` list only sites that pass
  the same check. `ADMIN_EMAILS` bypasses any site, but only for an email the
  provider marks `email_verified: true`. `/admin/sites` mutations need the
  owner/admin role and a same-origin request (CSRF guard). `/switch-org` is
  IDOR-checked against the signed session's org list.

## Development

```bash
npm install          # Install all workspace dependencies
npm run dev          # Start worker + dashboard in dev mode
npm run build        # Build all packages (PUBLIC_API_BASE defaults to same-origin)
npm run test         # Run tests
npm run check        # typecheck + test + build everywhere (what CI runs)
```

`build` and `check` run turbo through `scripts/with-default-api-base.mjs`, which sets `PUBLIC_API_BASE=same-origin` when it is unset (the dashboard build fails without it). Set the variable yourself to build the dashboard for a named worker.

Builds need `packages/worker/wrangler.toml` (gitignored): `cp packages/worker/wrangler.toml.example packages/worker/wrangler.toml`. Local sign-in settings: `packages/worker/.dev.vars.example` (see CONTRIBUTING.md).

## Deployment

```bash
npm create flarelytics@latest my-analytics   # self-hosters; first release not yet published
bash packages/worker/setup.sh                # same CLI, built from a checkout (project in packages/worker/self-host)

cd packages/worker
npm run deploy       # manual path: builds the tracker bundle, then wrangler deploy

# Dashboard on its own origin (the hosted app.flarelytics.dev, or an advanced self-host).
# Self-hosters using the CLI do not need this: it deploys the dashboard with the worker.
cd packages/dashboard
PUBLIC_API_BASE=https://api.example.com npm run build   # bound to one worker; required, the build fails without it
npx wrangler pages deploy dist --project-name <name>    # CI: deploy-dashboard.yml
```

Before you deploy or edit a `wrangler.toml`, read `.claude/rules/deployment.md`: a deploy detaches every custom domain that is not listed as a route. Before rolling out SSO on a deployment with existing sites, read the backfill and `www.` migration notes in `.claude/rules/multi-org-sso.md`.

## Design System

Always read DESIGN.md before making any visual or UI decisions.
All font choices, colors, spacing, and aesthetic direction are defined there.
Do not deviate without explicit user approval.
In QA mode, flag any code that doesn't match DESIGN.md.

Key rules:
- **Accent is burnt orange (#dc6b14)** — warm, distinct from every competitor
- **Accent hover is #b45309** — for body-text links use #b45309 (WCAG AA), #dc6b14 for large/decorative
- **CTA buttons are dark (#1c1917), not orange** — orange is highlight, not action
- **All UI labels use monospace** — nav, buttons, section headers, data labels
- **Light mode landing page, dark code blocks** — the contrast is intentional
- **Satoshi for display only** — everything else is system fonts or monospace

## Content & Style

- No AI slop words
- Documentation should be direct, practical, code-first
- README targets developers who want to deploy in 5 minutes
- Every claim about features must be accurate

## Skill routing

When the user's request matches an available skill, ALWAYS invoke it using the Skill
tool as your FIRST action. Do NOT answer directly, do NOT use other tools first.
The skill has specialized workflows that produce better results than ad-hoc answers.

Key routing rules:
- Product ideas, "is this worth building", brainstorming → invoke office-hours
- Bugs, errors, "why is this broken", 500 errors → invoke investigate
- Ship, deploy, push, create PR → invoke ship
- QA, test the site, find bugs → invoke qa
- Code review, check my diff → invoke review
- Update docs after shipping → invoke document-release
- Weekly retro → invoke retro
- Design system, brand → invoke design-consultation
- Visual audit, design polish → invoke design-review
- Architecture review → invoke plan-eng-review

## Topic index

Subsystem detail is in `.claude/rules/`. A file loads by itself when you touch files in its `paths`; read it yourself when a question concerns the topic and you have not opened its files. Record a new decision in the topic's file; only a rule that any change can break (security, privacy, deploy, data) goes in CLAUDE.md.

| Topic | File |
|---|---|
| Worker endpoints: method, path, auth and purpose of every route | `.claude/rules/worker-endpoints.md` |
| Event types, Analytics Engine fields (`blob1`..`double3`), the `blob10` site filter, multi-site support | `.claude/rules/events-and-schema.md` |
| Query names by category, query filters, server-side tracking, periods | `.claude/rules/queries.md` |
| Kiiru pilot: paused v1 migration, dual-emit datasets, `v=1` query surface, loop view | `.claude/rules/v1-pilot-queries.md` |
| SSO sessions and cookies, same-origin dashboard mode, DNS-verified site ownership, roles, article prefix, API-key sessions, `?worker=` override, auth config, backfill and `www.` migration | `.claude/rules/multi-org-sso.md` |
| Custom domains on deploy, dashboard as worker assets, `PUBLIC_API_BASE`, worker `wrangler.toml` and secrets | `.claude/rules/deployment.md` |
