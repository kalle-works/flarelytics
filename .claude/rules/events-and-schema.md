---
paths:
  - "packages/worker/src/track.ts"
  - "packages/worker/src/queries/**"
  - "packages/worker/src/v1/**"
  - "packages/worker/src/public-stats.ts"
  - "packages/worker/src/hostname.ts"
  - "packages/tracker/src/**"
  - "packages/email-reports/src/**"
  - "packages/dashboard/src/lib/rows.ts"
  - "packages/landing/src/pages/docs/events.astro"
---

# Events, Analytics Engine schema and multi-site scoping

## Event Types

Events written to Analytics Engine:
- `pageview` — Page views with referrer, UTM params, device, browser, country. Fires on load and on SPA route changes (pushState/replaceState/popstate); opt out with `data-no-spa`
- `outbound` — External link clicks, including middle-click (destination in blob5); subdomains of the current site count as internal, not outbound
- `timing` — Time on page in seconds, per *visible period* (resets on tab switch/pagehide, not cumulative since load); seconds stored in `double2`
- `scroll_depth` — Scroll milestones 25/50/75/100% via IntersectionObserver (opt-in); depth in blob5
- `bot_hit` — Bot traffic recorded separately for analytics; UA in blob5
- `(custom)` — Any event via `flarelytics.track('event', { props })` — name in blob4, props in blob5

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

## Multi-Site Support

One worker can serve multiple sites. The site hostname is derived from the `Origin` header on each `/track` request and stored in `blob10`. All queries accept `?site=hostname.com` and filter by `blob10`. The dashboard has a site switcher for switching between configured sites.
