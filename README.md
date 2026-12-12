# Flarelytics

[![CI](https://github.com/kalle-works/flarelytics/actions/workflows/ci.yml/badge.svg)](https://github.com/kalle-works/flarelytics/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![Docs](https://img.shields.io/badge/docs-flarelytics.dev-dc6b14)](https://flarelytics.dev/docs/)

Privacy-first web analytics that runs entirely on Cloudflare. No cookies, no external dependencies, 5-minute setup.

**Website:** [flarelytics.dev](https://flarelytics.dev)

## Why Flarelytics?

- **100% Cloudflare** — Workers + Analytics Engine. No databases, no servers, no third-party services.
- **Privacy by architecture** — No cookies. No fingerprinting. Daily-rotating visitor hash that resets every 24 hours. GDPR/CCPA compliant without a cookie banner.
- **Under 2KB gzipped** — The tracking script is smaller than most cookie consent popups.
- **Custom events** — Track signups, purchases, clicks, or anything else with `flarelytics.track('event', { props })`.
- **Scroll depth** — Optional IntersectionObserver-based tracking at 25/50/75/100% milestones.
- **Email reports** — Weekly digests with traffic trends, top pages, and anomaly alerts.
- **Open source** — MIT licensed. Self-host on your own Cloudflare account.

## Quick start

### 1. Deploy the worker

You need a Cloudflare account, Node.js 22 or newer, and an API token with **Account > Account Analytics > Read** ([create one](https://dash.cloudflare.com/profile/api-tokens)).

```bash
npm create flarelytics@latest my-analytics
```

`create-flarelytics` is released together with the worker, and its first release has not been published yet. Until it is, run the same CLI from a checkout:

```bash
git clone https://github.com/kalle-works/flarelytics.git
cd flarelytics
bash packages/worker/setup.sh
```

`setup.sh` installs dependencies, builds the CLI and runs it. The deploy project goes to `packages/worker/self-host` (gitignored), and running the script again updates the worker.

The CLI asks for the Cloudflare account, worker name, dataset name, your site origins and the API token. It then creates the KV namespace, sets the secrets (`QUERY_API_KEY`, `VISITOR_SALT` and `SESSION_SECRET` are generated), deploys the worker with the dashboard, checks `/health` and prints the dashboard URL, the tracker snippet and your API key once. Save the key. See [packages/create-flarelytics](packages/create-flarelytics/README.md) for details and updating.

<details>
<summary>Deploy by hand with wrangler</summary>

```bash
git clone https://github.com/kalle-works/flarelytics.git
cd flarelytics && npm install
cd packages/worker
cp wrangler.toml.example wrangler.toml     # gitignored

npx wrangler kv namespace create SITE_CONFIG   # paste the returned id into wrangler.toml
# Edit wrangler.toml: account_id, ALLOWED_ORIGINS

npm run deploy      # builds the tracker bundle, then wrangler deploy
npx wrangler secret put QUERY_API_KEY    # random string: programmatic access and dashboard key sign-in
npx wrangler secret put CF_API_TOKEN     # CF API token (Analytics Engine read)
npx wrangler secret put CF_ACCOUNT_ID    # your CF account ID
npx wrangler secret put SESSION_SECRET   # random, 32+ characters: signs dashboard sessions
npx wrangler secret put VISITOR_SALT     # optional: salts the daily visitor hash
```

</details>

### 2. Add the tracking script

```html
<!-- Basic tracking -->
<script defer data-endpoint="https://your-worker.workers.dev" src="https://your-worker.workers.dev/tracker.js"></script>

<!-- With scroll depth tracking -->
<script defer data-endpoint="https://your-worker.workers.dev" data-scroll-depth src="https://your-worker.workers.dev/tracker.js"></script>
```

Pageviews, outbound link clicks and time on page are tracked automatically. Client-side navigation in single-page apps (React Router, Vue Router, Astro view transitions) fires a pageview on each route change. The tracker sends nothing from `localhost`, `127.0.0.1`, `[::1]` or `file:` pages, so a local `npm run dev` doesn't send test traffic into production. Both behaviours have attributes:

```html
<!-- Disable automatic SPA pageview tracking -->
<script defer data-endpoint="https://your-worker.workers.dev" data-no-spa src="https://your-worker.workers.dev/tracker.js"></script>

<!-- Send events even on localhost (useful when testing against a real worker) -->
<script defer data-endpoint="https://your-worker.workers.dev" data-allow-localhost src="https://your-worker.workers.dev/tracker.js"></script>
```

To bundle the tracker instead, install `@flarelytics/tracker` once its first release is published (see [packages/tracker](packages/tracker/README.md) for the options):

```js
import { init, track } from '@flarelytics/tracker'

init('https://your-worker.workers.dev', { scrollDepth: true })
track('signup', { props: { plan: 'pro' } })
```

### 3. Verify it works

```bash
curl https://your-worker.workers.dev/health
# { "status": "healthy", "checks": { ... }, "version": "..." }

# Visit your site, wait about 30 seconds, then:
curl -H "X-API-Key: your-api-key" \
  "https://your-worker.workers.dev/query?q=daily-views&period=7d&site=yoursite.com"
# { "data": [{ "date": "2026-04-12", "views": 1 }] }
```

### 4. Open the dashboard

If you used `create-flarelytics` or `setup.sh`, the dashboard is already deployed: the worker serves it at its own URL. Open `https://<your-worker>.workers.dev/` and sign in with your API key. The dashboard and the API share one origin, so sign-in works on the plain `workers.dev` URL in every browser. You don't need a custom domain or any cookie settings.

#### Hosting the dashboard on its own domain

If you deployed the worker by hand, or want the dashboard on a separate domain, build it for your worker and deploy it to Cloudflare Pages.

**Plan the domains first.** The dashboard signs in with a session cookie that the worker sets. If the dashboard and the worker are on different sites (`*.pages.dev` and `*.workers.dev` are), Safari and Chrome with third-party cookies blocked drop the cookie and sign-in fails. Put both on subdomains of one domain you control, for example `app.yoursite.com` (dashboard) and `api.yoursite.com` (worker).

1. Serve the worker on a custom domain. In the worker's `wrangler.toml` (the CLI keeps routes when you run it again). Wrangler replaces the worker's custom-domain set on every deploy, so list every custom domain the worker serves or the ones you leave out are detached:

   ```toml
   [[routes]]
   pattern = "api.yoursite.com"
   custom_domain = true
   ```

2. Tell the worker about the dashboard, in the same file:

   ```toml
   [vars]
   DASHBOARD_URL = "https://app.yoursite.com"   # the dashboard's http(s) URL
   COOKIE_DOMAIN = "yoursite.com"               # shared parent domain
   ```

   Without `DASHBOARD_URL`, sign-in answers 503.

3. Build the dashboard against the worker and deploy it to Cloudflare Pages:

   ```bash
   cd packages/dashboard
   PUBLIC_API_BASE=https://api.yoursite.com npm run build
   npx wrangler pages deploy dist --project-name my-analytics-dashboard
   ```

   Then add `app.yoursite.com` as a custom domain of that Pages project.

To serve the dashboard from a worker you deployed by hand, build it with `PUBLIC_API_BASE=same-origin`, point `[assets] directory` in the worker's `wrangler.toml` at the build output, and set `DASHBOARD_ORIGIN_MODE = "same-origin"` under `[vars]`.

Same-origin mode trusts the whole origin the request came to, so the worker's hostname must be used only by this worker: the `workers.dev` URL, or a route with `custom_domain = true`. Never use a route pattern on a zone you also serve pages from, such as `yoursite.com/api/*`: every page on that origin would then be trusted for key sign-in and admin changes. The worker trusts its own origin only over `https`, or `http` on `localhost`, `127.0.0.1` and `[::1]` for `wrangler dev`.

`PUBLIC_API_BASE` is fixed at build time, and the build fails without it. On a production build, `?worker=` only accepts a loopback worker (`http://localhost:8787`), so a link can't point your dashboard at someone else's worker.

**Sign in with your API key.** When the worker has no `OIDC_*` variables, the dashboard shows an API-key form. The key is your `QUERY_API_KEY`. The worker checks it and sets a signed session cookie, so the browser never stores the key. Rotating `QUERY_API_KEY` signs out every API-key session. Signed in this way you can add and remove sites from the dashboard; they go into the worker's `/track` allowlist.

**Sign in with SSO.** With `OIDC_ISSUER` and `OIDC_CLIENT_ID` set (plus `OIDC_REDIRECT_URI`, and the `OIDC_CLIENT_SECRET` secret), the dashboard shows an SSO button instead and key sign-in answers 404. You see the sites your organization owns, with an org switcher if you belong to more than one. Adding a site there requires a DNS TXT record (see [Site ownership](#site-ownership-sso)).

Programmatic access uses the `X-API-Key` header either way.

## Architecture

```
packages/
  worker/         Cloudflare Worker: event tracking + query API
  tracker/        Client-side script (under 2KB gzipped): pageviews, outbound links, custom events, scroll depth
  create-flarelytics/  CLI that deploys the worker to your Cloudflare account
  dashboard/      Astro static site: analytics dashboard with charts and tables
  email-reports/  Cloudflare Worker cron: weekly email digests
  landing/        Astro static site: flarelytics.dev marketing + docs
```

## Event Types

| Event | Tracked automatically | Description |
|---|---|---|
| `pageview` | Yes | Page load with referrer and UTM params |
| `outbound` | Yes | External link clicks |
| `timing` | Yes | Time on page in seconds (fires on `visibilitychange`) |
| `scroll_depth` | Opt-in | Scroll milestones at 25/50/75/100% |
| `bot_hit` | Yes | Bot traffic recorded separately (UA in blob5) |
| `(custom)` | Manual | Any event via `flarelytics.track()` |

## API

### Track events

```bash
POST /track
Content-Type: application/json

{
  "event": "pageview",
  "path": "/pricing",
  "referrer": "google.com",
  "utm_source": "newsletter"
}
```

### Custom events

```bash
POST /track

{
  "event": "signup",
  "path": "/pricing",
  "props": { "plan": "pro", "source": "hero-cta" }
}
```

### Query analytics

```bash
GET /query?q=<query-name>&period=30d&site=yoursite.com
X-API-Key: your-api-key
```

**Periods:** `7d`, `14d`, `30d`, `60d`, `90d`. Analytics Engine keeps about 90 days of data, so there is nothing longer to query. Other values return 400.

Errors are JSON of the form `{ "error": "...", "hint": "..." }`; `hint` says how to fix the request or the configuration and is not present on every error.

#### Available queries

**Traffic**

| Query | Params | Description |
|---|---|---|
| `top-pages` | | Most viewed pages |
| `top-pages-visitors` | | Top pages with views and unique visitor counts |
| `top-pages-stories` | `?prefix=/a/` | Top pages under an article path prefix, with views and unique visitors. Without `prefix` it uses the site's stored `article_prefix` (set with `PATCH /admin/sites`); with neither it answers 400 |
| `daily-views` | | Pageviews per day |
| `daily-unique-visitors` | | Unique visitors per day (+ total views) |
| `total-sessions` | | Count of `timing` events in the period. The tracker sends one when a page's visible time, rounded to whole seconds, is at least 1, so a visit that switches tabs can count more than once and pages left immediately aren't counted. The dashboard shows it as "Engaged visits" |
| `total-pageviews` | | Total pageviews in period |
| `total-visitors` | | Total unique visitors in period |

**Referrers & Acquisition**

| Query | Params | Description |
|---|---|---|
| `referrers` | | Top referrer hostnames |
| `referrers-by-page` | `?page=/path` | Referrer breakdown for a specific page |
| `utm-campaigns` | | UTM campaign totals (source, medium, campaign) |
| `utm-campaign-trend` | | Daily UTM visits — when each post drove traffic |
| `utm-by-page` | `?page=/path` | UTM campaign breakdown for a specific page |

**Content & Engagement**

| Query | Params | Description |
|---|---|---|
| `page-views-over-time` | `?page=/path` | Daily views + visitors for one page |
| `page-timing` | | Average time on page in seconds per path |
| `timing-by-page` | `?page=/path` | Average time on page for a specific page |
| `bounce-rate-by-page` | `?event_name=N` | Bounce % per page (threshold seconds, default 10). Counts `timing` events, so pages whose visible time rounds to 0 seconds aren't in the denominator at all |
| `scroll-depth` | | Scroll depth distribution: how far visitors scroll across all pages |
| `scroll-depth-by-page` | | Scroll depth breakdown per page |
| `scroll-depth-for-page` | `?page=/path` | Scroll depth distribution for a specific page |

**Geography & Devices**

| Query | Params | Description |
|---|---|---|
| `countries` | | Views by country |
| `countries-by-page` | `?page=/path` | Country breakdown for one page |
| `devices` | | Pageviews by device type (mobile/tablet/desktop) |
| `browsers` | | Pageviews by browser |
| `operating-systems` | | Pageviews by operating system (Windows/macOS/iOS/Android/Linux/ChromeOS) |

**Revenue**

| Query | Params | Description |
|---|---|---|
| `revenue-by-event` | | Events with a revenue value — total, count, average (requires `value` in `/track` calls) |
| `revenue-over-time` | | Daily revenue totals and conversion counts |

**Conversions**

| Query | Params | Description |
|---|---|---|
| `outbound-links` | | External link click destinations |
| `page-performance` | | Pages with views vs custom event CTR |
| `custom-events` | | Custom event counts by name and properties |
| `conversion-funnel` | | Daily pageviews to custom events |
| `funnel-by-event` | `?event_name=signup` | Daily funnel for a specific custom event |
| `conversion-sources` | `?event_name=a,b` | Where converting visits came from: first pageview's referrer, utm_source and landing page per visitor-day (UTC) that fired any listed event (up to 10). Days without a pageview show as `(unattributed)`. Country, device, browser and OS filters work; page, referrer and utm filters return 400 |
| `event-properties` | `?event_name=name` | Counts per property value for one custom event (up to 100 values) |

**Live (30-minute window)**

| Query | Params | Description |
|---|---|---|
| `live-visitors` | | Visitors and pageviews in the last 30 minutes |
| `live-pages` | | Most visited pages in the last 30 minutes |
| `live-referrers` | | Top referrers in the last 30 minutes |
| `hourly-today` | | Pageviews by hour for the last 24 hours |

**Bot Reporting**

| Query | Params | Description |
|---|---|---|
| `bot-hits` | | Top bot user-agents |
| `bot-hits-total` | | Total bot hit count for the period |
| `bot-pages` | | Pages most targeted by bots |
| `bot-daily` | | Bot hits per day (trend) |
| `bot-countries` | | Countries where bot traffic originates |

#### Example: scroll depth per page

```bash
GET /query?q=scroll-depth-by-page&period=30d&site=yoursite.com
X-API-Key: your-api-key
```

```json
{
  "data": [
    { "path": "/a/my-article", "depth": "25", "count": 142 },
    { "path": "/a/my-article", "depth": "50", "count": 98 },
    { "path": "/a/my-article", "depth": "75", "count": 61 },
    { "path": "/a/my-article", "depth": "100", "count": 34 }
  ]
}
```

#### Example: UTM campaign trend

```bash
GET /query?q=utm-campaign-trend&period=30d&site=yoursite.com
X-API-Key: your-api-key
```

```json
{
  "data": [
    { "date": "2026-04-08", "utm_source": "bluesky", "utm_campaign": "post-abc123", "visits": 47 },
    { "date": "2026-04-09", "utm_source": "bluesky", "utm_campaign": "post-abc123", "visits": 12 }
  ]
}
```

#### Example: bounce rate with custom threshold

```bash
GET /query?q=bounce-rate-by-page&period=30d&site=yoursite.com&event_name=30
X-API-Key: your-api-key
```

```json
{
  "data": [
    { "path": "/", "bounced": 120, "sessions": 340, "bounce_pct": 35.3 },
    { "path": "/pricing", "bounced": 45, "sessions": 210, "bounce_pct": 21.4 }
  ]
}
```

### Public stats (no API key required)

```bash
GET /public-stats?site=yoursite.com
```

The site must be listed in `PUBLIC_STATS_SITES`, a comma-separated list of hostnames in `[vars]` (for example `PUBLIC_STATS_SITES = "yoursite.com,other.com"`). Any other site gets 403.

Returns a summary of the last 30 days: pageviews, visitors, top pages, referrers, countries, devices, daily views, and bot hit total. Useful for public analytics pages.

```json
{
  "period": "30d",
  "site": "yoursite.com",
  "stats": {
    "pageviews": 1234,
    "visitors": 567,
    "topPages": [{ "path": "/", "views": 300 }],
    "referrers": [{ "referrer": "google.com", "visits": 120 }],
    "countries": [{ "country": "FI", "views": 400 }],
    "devices": [{ "device": "desktop", "views": 800 }],
    "dailyViews": [{ "date": "2026-04-12", "views": 45 }],
    "botHitsTotal": 89
  }
}
```

### Health check

```bash
GET /health
```

```json
{ "status": "healthy", "checks": { "analytics_binding": true, ... }, "version": "0.2.0" }
```

Answers 503 with `"status": "degraded"` when a binding or secret is missing.

### Site management

`GET`, `POST`, `DELETE` and `PATCH /admin/sites` list, add and remove the sites the caller may manage and set per-site settings. How it behaves depends on how you authenticate:

| Auth | Sites it manages | POST body |
|---|---|---|
| `X-API-Key` | The global `/track` allowlist (origins) | `{ "origin": "https://example.com" }` |
| API-key dashboard session (no OIDC) | The same allowlist, by hostname | `{ "hostname": "example.com" }` |
| SSO session (owner/admin) | The active organization's DNS-verified sites | `{ "hostname": "example.com" }`, then `POST /admin/sites/verify` |

Session mutations must come from the dashboard's origin. Origins listed in `ALLOWED_ORIGINS` are configuration: removing one answers 409 until you take it out of `wrangler.toml`.

`PATCH /admin/sites` sets the article path prefix that `top-pages-stories` falls back to:

```bash
curl -X PATCH -H "X-API-Key: your-api-key" -H "Content-Type: application/json" \
  -d '{ "site": "yoursite.com", "article_prefix": "/a/" }' \
  https://your-worker.workers.dev/admin/sites
# { "site": "yoursite.com", "article_prefix": "/a/" }
```

The prefix starts and ends with `/` and is at most 64 characters. Send `null` or `""` to clear it.

### Site ownership (SSO)

With SSO, an organization can only query a site it has proven it controls. `POST /admin/sites` with `{ "hostname": "example.com" }` returns `202` and a pending claim. Add the TXT record it names, then call `POST /admin/sites/verify`:

```
_flarelytics.example.com  TXT  flarelytics-site-verification=<token>
```

Use the bare hostname, without `www.`: events from `www.example.com` are stored as `example.com`, and ownership follows the stored name. A verified claim grants exclusive ownership; another organization claiming the same host gets 409. Ownership recorded under `www.` by older releases no longer grants anything; see [UPGRADING.md](UPGRADING.md) for the migration script.

### Dashboard sign-in endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/auth/methods` | `{ "oidc": boolean, "apiKey": boolean }`: which sign-in the dashboard shows |
| `POST /api/auth/key-login` | `{ "key": "<QUERY_API_KEY>" }` sets the session cookie. 404 when OIDC is configured; 503 without `SESSION_SECRET`, or without a valid `DASHBOARD_URL` when the worker doesn't serve the dashboard itself (`DASHBOARD_ORIGIN_MODE = "same-origin"`); 401 for a wrong key |
| `GET /api/auth/login`, `/api/auth/oidc/callback` | SSO login (PKCE) |
| `GET /api/auth/me` | Current user, organizations, active organization, sites |
| `POST /api/auth/switch-org` | Change the active organization |
| `GET /api/auth/logout` | End the session |

### Versioned queries (v1)

The v0 queries above return the raw Cloudflare Analytics Engine envelope (`{ data: [...] }`). The v1 family is a separate query surface that runs several SQL calls inside the worker and returns one structured object.

v1 is a pilot. `/track` also writes to per-family datasets (`PAGEVIEW_EVENTS`, `ENGAGEMENT_EVENTS`, `SHARE_EVENTS`, `BOT_EVENTS`, `CUSTOM_EVENTS`), but only for the sites in `V1_EMIT_SITES` (`packages/worker/src/track.ts`), so `loop-overview` returns data only for those sites. The wider migration is paused; see [docs/archive/MIGRATION_PLAN.md](docs/archive/MIGRATION_PLAN.md).

Dispatch by adding `v=1`:

```bash
GET /query?v=1&q=loop-overview&site=yoursite.com&period=30d
X-API-Key: your-api-key
```

Available v1 queries (also discoverable via `GET /config` → `queries_v1`):

| Query | Description |
|---|---|
| `loop-overview` | Distribution Loop view: shares → social inbound → engaged reads → quality score, surfaced at canonical_url_hash level |

Example response (`loop-overview`):

```json
{
  "period": "'30' DAY",
  "site": "yoursite.com",
  "partial": false,
  "status": {
    "shares": "ok", "pageviews": "ok", "paths": "ok",
    "engagement": "ok", "socialInbound": "ok", "sharesTotal": "ok"
  },
  "kpis": {
    "articles_driving_shares": 47,
    "inbound_visits_from_social": 2341,
    "secondary_share_rate": 11.66,
    "avg_distribution_quality_score": 6.8
  },
  "articles": [
    {
      "canonical_url_hash": "a1b2c3d4e5f6",
      "path": "/articles/breaking",
      "first_seen": "2026-05-01T10:00:00Z",
      "shares_out": 125,
      "inbound_visits": 846,
      "engaged_reads": 488,
      "quality_score": 58
    }
  ]
}
```

When one or more underlying SQL buckets fails, the worker still returns 200 with `partial: true` and the affected KPIs as `null` (the dashboard renders `—`). The v0 query path is untouched — omit `v=1` and you get the v0 contract.

## Privacy

Flarelytics collects only what you need to understand your traffic:

| Collected | Why |
|---|---|
| Page path | Know which pages are visited |
| Referrer hostname | Know where traffic comes from |
| Country (from CF headers) | Geographic distribution |
| Daily visitor hash | Unique visitor count (resets daily) |
| UTM parameters | Campaign tracking |
| Device type, browser | Audience breakdown |
| Time on page (seconds) | Engagement measurement |
| Scroll depth milestones | Content engagement |
| Custom event data | Your defined events |

**Not collected:** IP addresses, raw user agents, cookies, device fingerprints, personal data.

The daily visitor hash is HMAC-SHA256 of `IP + User-Agent + site + UTC date`, keyed with `VISITOR_SALT` and truncated to 64 bits. It changes at midnight UTC, so visitors can't be followed across days or across sites.

## Analytics Engine Schema

Each event writes one row to Cloudflare Analytics Engine:

| Field | Value |
|---|---|
| `blob1` | Page path |
| `blob2` | Referrer hostname (`direct` if none) |
| `blob3` | Country code (from CF headers) |
| `blob4` | Event name (`pageview`, `timing`, `scroll_depth`, custom) |
| `blob5` | Event properties (pipe-separated values) |
| `blob6` | `utm_source` |
| `blob7` | `utm_medium` |
| `blob8` | `utm_campaign` |
| `blob9` | Visitor hash (daily-rotating HMAC-SHA256, 16 hex characters) |
| `blob10` | Site hostname (for multi-site support) |
| `blob11` | Device type (`mobile`/`tablet`/`desktop`) |
| `blob12` | Browser name |
| `blob13` | Operating system (Windows/macOS/iOS/Android/Linux/ChromeOS/Other) |
| `double1` | Event count (always 1) |
| `double2` | Time on page in seconds (only for `timing` events) |
| `double3` | Revenue/conversion value (0 unless `value` is sent in a `/track` call) |

## Comparison

| Feature | Flarelytics | Google Analytics | Plausible | Counterscale |
|---|---|---|---|---|
| Privacy-first | Yes | No | Yes | Yes |
| No cookies | Yes | No | Yes | Yes |
| Self-hosted | Yes | No | Yes | Yes |
| Runs on CF only | Yes | No | No | Yes |
| Scroll depth | Yes | Yes | No | No |
| Custom events | Yes | Yes | Yes | Limited |
| Email reports | Yes | Yes | Yes | No |
| Data retention | 90d (AE) | Unlimited | Unlimited | 90d |
| Setup time | 5 min | 10 min | 30 min | 5 min |
| Cost | Free (CF free tier) | Free | $20+/mo | Free |

## Multi-Site Setup

One worker can serve multiple sites. The site hostname is derived automatically from the `Origin` header on each `/track` request.

### 1. Allow multiple origins

In your `wrangler.toml`:

```toml
[vars]
ALLOWED_ORIGINS = "https://site-a.com,https://site-b.com,https://blog.example.com"
```

### 2. Add the tracker to each site

Each site uses the same worker URL:

```html
<!-- On site-a.com -->
<script defer data-endpoint="https://your-worker.workers.dev" src="https://your-worker.workers.dev/tracker.js"></script>

<!-- On site-b.com — same script, same worker -->
<script defer data-endpoint="https://your-worker.workers.dev" src="https://your-worker.workers.dev/tracker.js"></script>
```

### 3. Query by site

All queries accept a `?site=` parameter to filter by hostname:

```bash
# Traffic for site-a.com only
curl -H "X-API-Key: your-key" "https://your-worker/query?q=daily-views&period=7d&site=site-a.com"

# Traffic for site-b.com
curl -H "X-API-Key: your-key" "https://your-worker/query?q=daily-views&period=7d&site=site-b.com"
```

The dashboard has a site switcher dropdown for switching between configured sites.

## Troubleshooting

### No data showing in dashboard

1. Check the worker is running: `curl https://your-worker.workers.dev/health`
2. Verify the tracking script is loaded: open browser DevTools → Network tab → look for `tracker.js`
3. Check CORS: your site's origin must be in `ALLOWED_ORIGINS` in wrangler.toml
4. Wait 30-60 seconds — Analytics Engine has a short ingestion delay

### Dashboard sign-in fails

- `503` with "DASHBOARD_URL is not set or invalid": set `DASHBOARD_URL` to the dashboard's http(s) URL in `wrangler.toml` and deploy. If the worker serves the dashboard itself, set `DASHBOARD_ORIGIN_MODE = "same-origin"` instead (only on a hostname used by this worker alone, never a zone route like `yoursite.com/api/*`).
- `503` with "SESSION_SECRET is not set": run `npx wrangler secret put SESSION_SECRET` with a random value of 32 or more characters.
- "The browser did not keep the cookie": the dashboard and the worker are on different sites. Put both under one domain and set `COOKIE_DOMAIN`.
- The dashboard talks to the wrong worker: rebuild it with `PUBLIC_API_BASE` set to your worker's URL.

### "Unauthorized" on query endpoint

The `X-API-Key` header must match the `QUERY_API_KEY` secret you set:

```bash
# Set or update the key
npx wrangler secret put QUERY_API_KEY

# Test it
curl -H "X-API-Key: your-key" "https://your-worker/query?q=daily-views&period=7d&site=yoursite.com"
```

### "Forbidden" on /track

Your site's origin is not in `ALLOWED_ORIGINS`. Add it to `wrangler.toml` and redeploy:

```toml
[vars]
ALLOWED_ORIGINS = "https://yoursite.com,http://localhost:3000"
```

### Bot traffic overwhelming real data

Flarelytics filters bots automatically and records them separately. Check the Bot Traffic section in the dashboard to see what's being filtered. To change what counts as a bot, edit the pattern lists in `packages/worker/src/classifier/index.ts`.

### Analytics Engine 90-day limit

Cloudflare Analytics Engine retains data for 90 days. For longer retention, set up the email reports worker to receive weekly digests, or query the API periodically and store results in KV or an external database.

## Development

```bash
npm install       # Install all workspace dependencies
npm run dev       # Start worker + dashboard in dev mode
npm run build     # Build all packages
npm run test      # Run tests
npm run check     # Typecheck, test and build everything, as CI does
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for local sign-in setup and commit conventions. Upgrading from an earlier version: [UPGRADING.md](UPGRADING.md).

## License

MIT
