# Upgrading Flarelytics

## 0.2.0 → next release

This release is a clean-up pass: it removes things nothing used, changes a few visible names and makes dashboard sign-in explicit. Read "What breaks" before you deploy.

### What breaks

- **`period=180d` is gone.** Analytics Engine keeps about 90 days, so 180d never returned more than 90. The valid periods are `7d`, `14d`, `30d`, `60d` and `90d`; anything else answers 400 with a hint. Change any script, bookmark or dashboard embed that passes `180d`.
- **Dashboard sign-in needs `DASHBOARD_URL`.** SSO login and API-key sign-in both only accept requests from the origin named in `DASHBOARD_URL`, and it must be an `http://` or `https://` URL. Without it, sign-in answers 503. Set it in `wrangler.toml` `[vars]` and redeploy:

  ```toml
  [vars]
  DASHBOARD_URL = "https://app.yoursite.com"
  COOKIE_DOMAIN = "yoursite.com"
  ```

  Sessions are signed with `SESSION_SECRET` (32 or more characters). Set it with `npx wrangler secret put SESSION_SECRET` if the worker doesn't have one yet; `create-flarelytics` and `setup.sh` generate it.
- **Dashboard and worker must share a site.** Put them on subdomains of one domain and set `COOKIE_DOMAIN` to it. On different sites (`*.pages.dev` and `*.workers.dev`, for example) Safari and Chrome with third-party cookies blocked drop the session cookie.
- **The dashboard is built for one worker.** Build it with `PUBLIC_API_BASE` set to your worker's URL. In production builds, `?worker=` is only honoured for loopback addresses such as `http://localhost:8787`.
- **Sites owned under `www.` need migrating** (SSO deployments). Ownership is now stored under the bare hostname, and the DNS TXT record goes at `_flarelytics.<bare hostname>`. Records written under `www.` by older releases grant nothing. See "Migrating www. ownership" below.

### Sign-in for self-hosters

Without `OIDC_*` variables, the dashboard now signs in with your `QUERY_API_KEY` (`POST /api/auth/key-login`; `GET /api/auth/methods` tells the dashboard which form to show). With OIDC configured, key sign-in answers 404 and `X-API-Key` keeps working for programmatic access. Rotating `QUERY_API_KEY` ends every API-key session.

### Removed bindings

The v1 migration is paused (see [docs/archive/MIGRATION_PLAN.md](docs/archive/MIGRATION_PLAN.md)). These bindings are gone from the worker and from `wrangler.toml.example`:

- D1 `DIMENSIONS`
- Queue `ENRICH_QUEUE` and its dead-letter queue
- R2 `ARCHIVE`
- Analytics Engine `PERFORMANCE_EVENTS`

Nothing read them. You can delete them from your `wrangler.toml`, or leave them: the worker ignores them. Resources you created for them stay in your account until you delete them. The per-family datasets (`PAGEVIEW_EVENTS`, `ENGAGEMENT_EVENTS`, `SHARE_EVENTS`, `BOT_EVENTS`, `CUSTOM_EVENTS`) remain as a pilot, and `/track` writes to them only for sites listed in `V1_EMIT_SITES`.

`wrangler.toml.example` now deploys once you set `account_id` and `ALLOWED_ORIGINS` and create the `SITE_CONFIG` KV namespace (`npx wrangler kv namespace create SITE_CONFIG`, then paste its id).

### Self-hosting with `create-flarelytics`

`bash packages/worker/setup.sh` is now a thin wrapper that builds `create-flarelytics` from your checkout and runs it. The CLI deploys the real worker, creates the KV namespace and generates `QUERY_API_KEY`, `VISITOR_SALT` and `SESSION_SECRET`. Running it again in the same directory updates the worker and keeps your secrets, routes and extra `[vars]`. The CLI also deploys the dashboard, as static assets of the same worker (see "One URL for dashboard and worker" below).

### One URL for dashboard and worker

`create-flarelytics` now deploys the dashboard together with the worker. The worker serves it as static assets and runs with `DASHBOARD_ORIGIN_MODE = "same-origin"`: the only trusted dashboard origin is the origin of the request itself, and the session cookie is host-only. Open `https://<your-worker>.workers.dev/` and sign in with your API key.

If you set up a project with an earlier version of the CLI and added `DASHBOARD_URL` and `COOKIE_DOMAIN` (dashboard on Cloudflare Pages), running the CLI again changes this:

- `DASHBOARD_URL` and `COOKIE_DOMAIN` are ignored. The CLI prints a warning when it finds them and leaves them in `wrangler.toml`; remove them to stop the warning.
- The old Pages dashboard can no longer sign in to the worker. Use the worker URL instead and delete the Pages project when you no longer need it.
- Existing sessions end, because the cookie moves from the shared domain to the worker's host. Everyone signs in again.

Same-origin mode needs a hostname used only by this worker: the `workers.dev` URL, or a `custom_domain = true` route. Don't use a route pattern on a zone you also serve pages from, such as `yoursite.com/api/*`: every page on that origin would be trusted for key sign-in and admin changes. The worker trusts its own origin only over `https`, or `http` on `localhost`, `127.0.0.1` and `[::1]` for `wrangler dev`.

To keep the dashboard on its own origin, don't re-run the CLI over that project, or leave `DASHBOARD_ORIGIN_MODE` unset in a worker you deploy by hand.

### Changed names and behaviour

- **Dashboard labels.** "Sessions" is now "Engaged visits", and "Conv. Rate" is now "Events per pageview". The query names (`total-sessions` and the others) are unchanged, as are their results.
- **`top-pages-stories`** takes `?prefix=/a/`. Without it, the worker uses the site's stored `article_prefix`, which you set with `PATCH /admin/sites` (`{ "site": "example.com", "article_prefix": "/a/" }`). With neither, it answers 400. If the stored prefix can't be read it answers 503 rather than returning a wrong list.
- **Error responses** are always JSON of the form `{ "error": "...", "hint": "..." }` (`hint` is optional). That now includes `/api/auth/login`, `/api/auth/oidc/callback` and the 401 from `/api/auth/me`. Some errors carry extra fields such as `sites` or `verification`. Status codes are unchanged. If your code parses error bodies, check it against this shape.
- **`DELETE /admin/sites` with `X-API-Key`** keeps a site's settings unless it removed the site's last origin and no organization owns the site.

### Migrating `www.` ownership

SSO deployments only. Run once, from `packages/worker`, against the account that owns the `SITE_CONFIG` namespace:

```bash
node scripts/migrate-www-ownership.mjs          # dry run: prints the plan, writes nothing
node scripts/migrate-www-ownership.mjs --apply  # performs it
```

The script deletes `www.`-form ownership keys and list entries and tells you which sites need to prove the apex again. To keep a `www.`-only site with its organization after you've confirmed the organization controls the apex, add `--grant example.com=<orgId>` to both runs. Run `node scripts/migrate-www-ownership.mjs --help` or read the header of the script for the remaining options (`--binding`, `--namespace-id`, `--config`, `--env`, `--local`).

### How to upgrade

- Deployed with `create-flarelytics` or `setup.sh`: run it again in the same directory with `bash packages/worker/setup.sh` from a newer checkout. Once `create-flarelytics` is published to npm (its first release hasn't happened yet), `npm create flarelytics@latest my-analytics` does the same. The dashboard is then served at the worker URL and needs no `DASHBOARD_URL` or `COOKIE_DOMAIN`.
- Deployed by hand: pull, then `cd packages/worker && npm run deploy`, and add the settings above.
- Dashboard on its own origin: rebuild and redeploy it with `PUBLIC_API_BASE` set. Projects deployed with the CLI get the dashboard from the worker and skip this.

The tracker script is served by the worker, so it updates with the worker.

## 0.1.0 → 0.2.0

### Breaking changes

None.

### New features

- **Bot analytics:** Bot traffic is now recorded and visible in the dashboard. Previously bots were silently dropped. No action needed — the worker automatically starts recording bot hits after upgrade.
- **Time-on-page tracking:** The tracker now automatically fires `timing` events via `visibilitychange`. No configuration needed.
- **Article drill-down:** Click any row in Top Pages to see per-page analytics (views, visitors, scroll depth, referrers, countries, UTM).
- **Docs site:** Documentation is now available at flarelytics.dev/docs/.

### How to upgrade

1. Pull the latest code:
   ```bash
   git pull origin main
   ```

2. Redeploy the worker:
   ```bash
   cd packages/worker
   npx wrangler deploy
   ```

3. Redeploy the dashboard (if self-hosted):
   ```bash
   cd packages/dashboard
   npx wrangler pages deploy dist
   ```

4. Redeploy the landing page (if self-hosted):
   ```bash
   cd packages/landing
   npx astro build && npx wrangler pages deploy dist
   ```

The tracker script is served from your worker, so it updates automatically when you redeploy the worker.

### New endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /public-stats` | Public analytics summary (no API key). Returns 30-day pageviews, visitors, top pages, referrers, countries, devices, and bot hits. Used by the flarelytics.dev/stats page. |

### New queries

These queries are available after upgrading the worker:

| Query | Description |
|-------|-------------|
| `bot-hits` | Top bot user-agents |
| `bot-hits-total` | Total bot hit count |
| `bot-pages` | Pages most targeted by bots |
| `bot-daily` | Bot hits per day (trend) |
| `bot-countries` | Bot traffic by country |
| `referrers-by-page` | Referrers for a specific page (?page=) |
| `timing-by-page` | Avg time on a specific page (?page=) |
| `scroll-depth-for-page` | Scroll depth for a specific page (?page=) |
| `utm-by-page` | UTM campaigns for a specific page (?page=) |
| `total-sessions` | Total sessions in period (based on timing events) |
| `live-visitors` | Visitors and pageviews in the last 30 minutes |
| `live-pages` | Most visited pages in the last 30 minutes |
| `live-referrers` | Top referrers in the last 30 minutes |
| `hourly-today` | Pageviews by hour for the last 24 hours |

### New error response format

Worker error responses now return JSON with hints:

```json
{ "error": "Unauthorized", "hint": "Include X-API-Key header with your QUERY_API_KEY." }
```

Previously errors returned bare strings like `"Unauthorized"`. If your code parses error responses, update it to expect JSON.
