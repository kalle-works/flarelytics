---
paths:
  - "packages/worker/src/queries/v1/**"
  - "packages/worker/src/v1/**"
  - "packages/worker/src/track.ts"
  - "packages/dashboard/src/pages/loop.astro"
  - "docs/archive/**"
---

# v1 pilot datasets and queries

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
