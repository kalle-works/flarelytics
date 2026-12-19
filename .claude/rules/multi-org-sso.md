---
paths:
  - "packages/worker/src/auth/**"
  - "packages/worker/src/admin.ts"
  - "packages/worker/src/allowed-origins.ts"
  - "packages/worker/src/article-prefix.ts"
  - "packages/worker/src/hostname.ts"
  - "packages/worker/src/cors.ts"
  - "packages/worker/scripts/**"
  - "packages/worker/.dev.vars.example"
  - "packages/dashboard/src/lib/sign-in.ts"
  - "packages/dashboard/src/lib/sites.ts"
  - "packages/dashboard/src/lib/articles.ts"
  - "packages/dashboard/src/lib/worker-origin.ts"
---

# Organizations, SSO and site ownership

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
