---
paths:
  - "packages/worker/src/index.ts"
  - "packages/worker/src/admin.ts"
  - "packages/worker/src/auth/routes.ts"
  - "packages/worker/src/public-stats.ts"
  - "packages/worker/src/cors.ts"
  - "packages/worker/src/tracker-script.ts"
  - "packages/landing/src/pages/docs/api.astro"
---

# Worker HTTP API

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
