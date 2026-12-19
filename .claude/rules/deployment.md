---
paths:
  - "packages/*/wrangler.toml*"
  - "packages/worker/setup.sh"
  - "packages/worker/src/env.ts"
  - "packages/create-flarelytics/**"
  - "packages/dashboard/astro.config.mjs"
  - "scripts/with-default-api-base.mjs"
  - ".github/workflows/deploy-*.yml"
---

# Deployment and worker configuration

## Deployment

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
