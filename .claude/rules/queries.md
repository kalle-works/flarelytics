---
paths:
  - "packages/worker/src/queries/v0*"
  - "packages/landing/src/lib/docs-parity.test.ts"
  - "packages/landing/src/pages/docs/api.astro"
  - "packages/landing/src/pages/docs/playground.astro"
  - "packages/dashboard/src/lib/api.ts"
  - ".claude/skills/flarelytics/**"
---

# Query API (v0)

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
