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

## Worker Endpoints

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| POST | `/track` | CORS origin check | Record events |
| GET | `/query` | Session cookie (org-scoped) OR X-API-Key (full) | Run predefined analytics queries |
| GET | `/public-stats` | CORS origin check | Public analytics summary (no API key) |
| GET | `/tracker.js` | None | Serve auto-configured tracking script |
| GET | `/health` | None | Health check |
| GET | `/config` | None | Available queries and event types |
| GET/POST/DELETE | `/admin/sites` | Session (owner/admin, org-scoped; API-key session edits the global allowlist) OR X-API-Key (legacy global) | List / claim / remove the org's sites |
| PATCH | `/admin/sites` | Session (owner/admin of the owning org, superadmin, API-key session) + same-origin, OR X-API-Key | Set or clear a site's `article_prefix`: `{ site, article_prefix }` |
| POST | `/admin/sites/verify` | Session (owner/admin) + same-origin | Verify a pending site claim via DNS TXT |
| GET | `/api/auth/login` | None → redirects to OIDC | Start SSO login (PKCE) |
| GET | `/api/auth/oidc/callback` | OIDC flow cookie | Finish login, set session cookie |
| GET | `/api/auth/methods` | None | Sign-in methods this deployment offers: `{ oidc, apiKey }` |
| POST | `/api/auth/key-login` | Same-origin + `{ "key": QUERY_API_KEY }` | API-key sign-in, only when OIDC is not configured (404 otherwise) |
| GET | `/api/auth/me` | Session cookie | Current user: kind, orgs, active_org, role, sites |
| POST | `/api/auth/switch-org` | Session cookie + same-origin | Change active organization |
| GET | `/api/auth/logout` | Session cookie | Clear session + OIDC end-session |

## Event Types

Events written to Analytics Engine:
- `pageview` — Page views with referrer, UTM params, device, browser, country. Fires on load and on SPA route changes (pushState/replaceState/popstate); opt out with `data-no-spa`
- `outbound` — External link clicks, including middle-click (destination in blob5); subdomains of the current site count as internal, not outbound
- `timing` — Time on page in seconds, per *visible period* (resets on tab switch/pagehide, not cumulative since load); seconds stored in `double2`
- `scroll_depth` — Scroll milestones 25/50/75/100% via IntersectionObserver (opt-in); depth in blob5
- `bot_hit` — Bot traffic recorded separately for analytics; UA in blob5
- `(custom)` — Any event via `flarelytics.track('event', { props })` — name in blob4, props in blob5

## Privacy

- No cookies
- No fingerprinting
- Daily-rotating, per-site visitor hash (HMAC-SHA256 of IP+UA+site+date, keyed by `VISITOR_SALT`, truncated to 64 bits) for unique visitor counts
- Hash resets every day — no cross-day tracking
- GDPR/CCPA compliant by architecture
- Bot filtering built-in
- Tracker skips sending on `localhost`/`127.0.0.1`/`[::1]`/`file:` by default (`data-allow-localhost` opts in), so local dev doesn't send test traffic into production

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

Wrangler replaces the worker's custom-domain set on each deploy, so every custom domain the worker serves must be listed as a `[[routes]]` entry (`custom_domain = true`) in its `wrangler.toml`; any domain left out is detached. The CLI also builds the dashboard with `PUBLIC_API_BASE=same-origin` (scripts/build-dashboard.mjs, shipped in `dist/dashboard/`) and deploys it as static assets of the same worker: the generated `wrangler.toml` has `[assets] directory = "dashboard"` and `DASHBOARD_ORIGIN_MODE = "same-origin"`, so sign-in works on the plain workers.dev URL with no `DASHBOARD_URL` or `COOKIE_DOMAIN`. Assets are served before the worker; every other path, including all worker routes, reaches the worker (keep `not_found_handling` at its default: SPA mode would answer navigations like `/api/auth/login` with index.html). With a separately hosted dashboard (the hosted app.flarelytics.dev), dashboard and worker must be on one site (subdomains of `COOKIE_DOMAIN`), or Safari drops the session cookie. `npm run build` and `npm run check` build the dashboard with `PUBLIC_API_BASE=same-origin` unless `PUBLIC_API_BASE` is already set (also read from `packages/dashboard/.env*`); the dev server defaults to `http://localhost:8787`. `?worker=` is honoured only for loopback origins in production dashboard builds.

## Environment Variables

### Worker (wrangler.toml)
```toml
name = "my-site-analytics"
account_id = "your-cf-account-id"

[[analytics_engine_datasets]]
binding = "ANALYTICS"
dataset = "my-site"

[vars]
ALLOWED_ORIGINS = "https://mysite.com"
DATASET_NAME = "my-site"
```

### Secrets (set via `wrangler secret put`)
- `QUERY_API_KEY` — Random string for dashboard authentication
- `CF_API_TOKEN` — Cloudflare API token with Analytics Engine read access
- `CF_ACCOUNT_ID` — Your Cloudflare account ID
- `VISITOR_SALT` — Secret pepper for the visitor hash; falls back to `QUERY_API_KEY` if unset
- `SESSION_SECRET` — Signs dashboard session cookies (SSO and API-key sign-in); required for sign-in

## Analytics Engine Schema

Each event writes one row. Always use these field names in queries:

| Field | Content |
|---|---|
| `blob1` | Page path |
| `blob2` | Referrer hostname (`direct` if none) |
| `blob3` | Country code (from CF headers) |
| `blob4` | Event name (`pageview`, `timing`, `scroll_depth`, custom) |
| `blob5` | Event properties (pipe-separated values) |
| `blob6` | `utm_source` |
| `blob7` | `utm_medium` |
| `blob8` | `utm_campaign` |
| `blob9` | Visitor hash (daily-rotating HMAC-SHA256, 16 hex chars) |
| `blob10` | Site hostname — REQUIRED in all WHERE clauses for multi-site support |
| `blob11` | Device type (`mobile`/`tablet`/`desktop`) |
| `blob12` | Browser name (Chrome/Firefox/Safari/Edge/Opera/DuckDuckGo/Other) |
| `blob13` | Operating system (Windows/macOS/iOS/Android/Linux/ChromeOS/Other) |
| `double1` | Event count (always 1) |
| `double2` | Time on page in seconds (only for `timing` events, use AVG) |
| `double3` | Revenue/conversion value (0 unless `value` field sent in track payload) |

All queries must include `AND blob10 = '${site}'` to scope to a single site.

## Available Queries

43 queries available via `GET /query?q=<name>&period=<period>&site=<hostname>`:

**Traffic:** `top-pages`, `top-pages-visitors`, `top-pages-stories` (?prefix=, else the site's stored `article_prefix`), `daily-views`, `daily-unique-visitors`, `total-sessions`, `total-pageviews`, `total-visitors`

**Revenue:** `revenue-by-event`, `revenue-over-time` (only populated when `value` field is sent in track calls)

**Query filters:** Append `&filter[key]=value` to any query to scope by dimension. Keys: `country` (2-letter code), `device` (mobile/tablet/desktop), `browser`, `os` (Windows/macOS/iOS/Android/Linux/ChromeOS), `referrer` (hostname), `page`, `utm_source`, `utm_campaign`.

**Server-side tracking:** POST to `/track` with `X-API-Key` header (no `Origin` required) and include `"site": "yoursite.com"` in the payload.

**Referrers:** `referrers`, `referrers-by-page` (?page=), `utm-campaigns`, `utm-campaign-trend`, `utm-by-page` (?page=)

**Content:** `page-views-over-time` (?page=), `page-timing`, `timing-by-page` (?page=), `bounce-rate-by-page` (?event_name=seconds), `scroll-depth`, `scroll-depth-by-page`, `scroll-depth-for-page` (?page=)

**Geo/Devices:** `countries`, `countries-by-page` (?page=), `devices`, `browsers`, `operating-systems`

**Conversions:** `outbound-links`, `page-performance`, `custom-events`, `conversion-funnel`, `funnel-by-event` (?event_name=), `conversion-sources` (?event_name=a,b), `event-properties` (?event_name=)

**Live (30-min window):** `live-visitors`, `live-pages`, `live-referrers`, `hourly-today`

**Bot reporting:** `bot-hits`, `bot-hits-total`, `bot-pages`, `bot-daily`, `bot-countries`

Periods: `7d`, `14d`, `30d`, `60d`, `90d` (Analytics Engine keeps about 90 days; other values return 400). Error bodies are `{ error, hint? }`. The dashboard labels `total-sessions` "Engaged visits".

## v1 Queries (Kiiru pilot)

Pilot status: the v1 schema migration is paused (see `docs/archive/MIGRATION_PLAN.md`). What shipped is the Kiiru pilot: `/track` dual-emits to the per-family datasets (PAGEVIEW_EVENTS, ENGAGEMENT_EVENTS, SHARE_EVENTS, BOT_EVENTS, CUSTOM_EVENTS) for `kiiru.fi` only (`V1_EMIT_SITES` in `track.ts`), and the `v=1` query below reads them. Every other site writes only to the legacy `ANALYTICS` dataset. The D1, Queue and R2 infrastructure from the plan was removed.

Versioned query surface for the pilot datasets (PAGEVIEW_EVENTS, ENGAGEMENT_EVENTS, SHARE_EVENTS). Dispatched by adding `v=1` to the request:

```
GET /query?v=1&q=<name>&site=<hostname>&period=<period>
```

| Query | Returns |
|---|---|
| `loop-overview` | `{ period, site, partial, status, kpis, articles[] }` — Distribution Loop view: shares → social inbound → engaged reads → quality score, surfaced at canonical_url_hash level |

v1 queries return a structured object (not the raw CF SQL `{data:[...]}` envelope). They aggregate multiple parallel SQL calls inside the worker using `Promise.all` over a per-bucket `tryRun` wrapper that catches its own errors and resolves to `null` (rather than `Promise.allSettled`), so partial failures degrade gracefully — failed buckets surface as `null` KPIs and `partial: true`. v0 queries are unchanged.

Loop view filters:
- `shares_out` counts only outbound clicks whose target URL was recognized as a known social platform (`bluesky`, `facebook`, `hn`, `reddit`, `x`, `mastodon`) — non-social outbound clicks (source links, ads) are excluded.
- `inbound_visits_from_social` counts pageviews whose `referrer_domain` matches a hostname allowlist (`SOCIAL_REFERRER_HOSTS` in `queries/v1/loop.ts`).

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

## Multi-Site Support

One worker can serve multiple sites. The site hostname is derived from the `Origin` header on each `/track` request and stored in `blob10`. All queries accept `?site=hostname.com` and filter by `blob10`. The dashboard has a site switcher for switching between configured sites.

## Multi-Organization Support (SSO)

Dashboard users authenticate via the palvelureppu OIDC provider
(`id.palvelureppu.fi`) and only see the sites their **active organization** owns.
Modeled on helpparibotti's multi-org auth.

- **Session:** a signed (HMAC-SHA256) cookie `__Secure-fl_session` carrying
  `sub`, `orgs[{id,name,role}]`, and `active_org`. Stateless — no server session
  store. Code lives in `packages/worker/src/auth/` (`crypto`, `oidc`, `session`,
  `session-refresh`, `middleware`, `routes`, `sites-store`).
- **Cookie scope:** with `COOKIE_DOMAIN=flarelytics.dev` the cookie is
  first-party same-site across `app.flarelytics.dev` (dashboard) and
  `api.flarelytics.dev` (worker) — `SameSite=Lax`, survives Safari/Chrome
  third-party-cookie blocking. Empty `COOKIE_DOMAIN` → degraded `SameSite=None`.
  With `DASHBOARD_ORIGIN_MODE = "same-origin"` the cookie is host-only with
  `SameSite=Lax` and `COOKIE_DOMAIN` is ignored.
- **Same-origin dashboard mode** (`DASHBOARD_ORIGIN_MODE = "same-origin"`,
  `auth/dashboard-mode.ts`): the worker serves the dashboard, so the request's
  own origin is the only trusted dashboard origin (CSRF guard, credentialed
  CORS, key-login, login/logout redirects to `/`); `DASHBOARD_URL` is not
  consulted and a cross-origin `Origin` is always refused. Any other value, or
  unset, keeps the split-origin rules unchanged.
- **Org→site ownership (DNS-verified, bare host only):** an org may only add a
  hostname it proves it controls. `POST /admin/sites` returns a pending claim
  with a DNS TXT record at the apex (`_flarelytics.<bare host>` =
  `flarelytics-site-verification=<token>`); `POST /admin/sites/verify` confirms
  it via DNS-over-HTTPS and grants exclusive ownership. Hostnames are stored
  bare (lowercase, leading `www.` labels stripped, as `/track` writes `blob10`),
  so the apex proof covers `www.<host>` too. A record at
  `_flarelytics.www.<host>` proves nothing, because `www` can be delegated to
  someone else. KV layout (all via `auth/sites-store.ts`): `org:<orgId>:sites`
  (verified site list), `site_owner:<bare host>` (global exclusive owner,
  blocks cross-tenant claims with 409), `site_claim:<orgId>:<bare host>`
  (pending token), `site_settings:<bare host>` (`{ article_prefix }`, cleared
  when the owner removes the site). Only bare keys and bare list entries grant anything. `www.`
  keys written by older releases are inert. This is the authz layer above AE:
  `blob10` is unchanged and `org_id` is never written to Analytics Engine.
- **Authorization:** `/query` normalizes `?site=` once to the bare host and
  needs it both in the active org's site list and in `site_owner:<bare host>`
  for that org. `GET /admin/sites` and `/api/auth/me` list only sites that pass
  the same check. `ADMIN_EMAILS` bypasses any site, but only for an email the
  provider marks `email_verified: true`. `/admin/sites` mutations need the
  owner/admin role and a same-origin request (CSRF guard). `/switch-org` is
  IDOR-checked against the signed session's org list.
- **Roles:** `owner`/`admin` manage sites; `member` is read-only.
- **Article prefix:** `top-pages-stories` takes `?prefix=` (e.g. `/a/`;
  `^/[A-Za-z0-9._~-]+(/[A-Za-z0-9._~-]+)*/$`, max 64); without it the site's
  stored `article_prefix` applies (any auth, X-API-Key scripts included), and
  with neither it answers 400. It matches with `startsWith(blob1, …)`, so `_`
  is literal. Each site may store one via
  `PATCH /admin/sites`; `/api/auth/me` and `GET /admin/sites` return it as
  `article_prefix`, and the dashboard shows Top Articles only when it is set.
- **API-key sessions (self-hosted, no OIDC):** without `OIDC_ISSUER`/`OIDC_CLIENT_ID`
  the dashboard shows an API-key form instead of the SSO button.
  `POST /api/auth/key-login` checks the key against `QUERY_API_KEY` and issues
  the same signed cookie with `kind: 'api_key'` and `key_fp` (first 16 hex of
  HMAC(SESSION_SECRET, key)). Such a session has X-API-Key power: every
  allowlisted site in `/api/auth/me` (loopback dev origins such as
  `http://localhost:4321` are not sites and are left out), any site on
  `/query`, and `POST /admin/sites { hostname }` adds the site's
  `https://<host>` and `https://www.<host>` origins to the global allowlist
  (no DNS claim, no label; same-origin guard). `DELETE` removes every KV
  origin of the site (any scheme, port or `www.`) and its settings, or answers
  409 and changes nothing while `ALLOWED_ORIGINS` lists it. It ends when
  `QUERY_API_KEY` is rotated or OIDC gets configured, and is never refreshed
  against OIDC. Key sign-in needs `SESSION_SECRET` and `DASHBOARD_URL` or
  same-origin mode (503 with a hint otherwise), takes bodies up to 4 KB and keys up to 512
  characters, and logs failed attempts without the key. The dashboard only
  offers the key form for the worker it was built for, never for a
  `?worker=` override.
- **`?worker=` override:** dashboard pages (index, loop, public) use the
  build-time worker (`PUBLIC_API_BASE`, resolved in `astro.config.mjs`;
  `same-origin` means the page's own origin). Production builds accept `?worker=`
  only for a loopback origin (localhost, 127.0.0.1, [::1], any port); dev
  builds accept any http(s) origin. Otherwise a link to the hosted dashboard
  could point its SSO button and queries at another origin.
- **Site settings lifecycle:** `site_settings:<host>` is cleared when the
  owning org removes the site, when a new org verifies the hostname, and when
  the X-API-Key path removes the site's last allowlisted origin.
- **Back-compat:** `X-API-Key` remains a full-access programmatic key for
  `/query`, `/admin/sites` (legacy global `allowed_origins`), and server-side
  `/track`. SSO is additive; unset OIDC vars → the SSO endpoints return 503 and
  the dashboard signs in with the API key instead.
- **Config:** `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_REDIRECT_URI`,
  `DASHBOARD_URL`, `DASHBOARD_ORIGIN_MODE`, `COOKIE_DOMAIN`, `ADMIN_EMAILS` in `wrangler.toml`; secrets
  `SESSION_SECRET`, `OIDC_CLIENT_SECRET` via `wrangler secret put`.
  Outside same-origin mode, `DASHBOARD_URL` must be an http(s) URL: it is the
  only trusted dashboard origin and the only post-login/logout target, with no
  localhost default (login, callback and key-login answer 503 without it). Local dev sets it in
  `packages/worker/.dev.vars` (copy `.dev.vars.example`).
- **Backfill:** existing `allowed_origins` sites belong to no org. Superadmins
  (`ADMIN_EMAILS`) see all sites immediately. At rollout, **seed ownership** for
  each currently-tracked hostname so nobody can first-claim it: set
  `site_owner:<bare host>` and add the bare host to `org:<ownerOrgId>:sites` in
  KV (e.g. via `wrangler kv key put`). New sites go through the DNS-verified
  claim flow.
- **www. ownership migration (run at rollout):** when deploying bare-host-only
  ownership, run `packages/worker/scripts/migrate-www-ownership.mjs` before or
  right after the deploy. After the deploy, ownership stored only under `www.`
  grants nothing; the script cleans it up and lists the orgs that must
  re-verify at the apex. By default it does a dry run and prints the plan;
  `--apply` writes it. Split ownership resolves to the bare owner, a same-org
  duplicate is deduped, and stale `www.` claims are deleted. A `www.`-only
  owner is reported as needing re-verification at the apex and is never
  renamed to the bare key. Use `--grant <host>=<orgId>` only after you have
  confirmed by hand that the org controls the apex. The script header
  documents usage.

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
