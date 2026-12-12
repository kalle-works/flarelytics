# Flarelytics roadmap

Flarelytics is free, self-hosted analytics on Cloudflare. The plan is to spread through developers who already use Cloudflare, and to leave room for a hosted tier later. Open-source users never get a reduced product so that a paid one looks better.

This file lists what is shipped, what comes next and what is parked. It carries no dates or traffic targets. Ideas and requests go to [GitHub Discussions](https://github.com/kalle-works/flarelytics/discussions).

## Shipped

- Worker with `/track`, 43 v0 queries, `/public-stats`, `/config` and multi-site support
- Tracker under 2KB gzipped: pageviews, SPA navigation, outbound links, time on page, scroll depth, custom events with revenue values
- Dashboard with live panel, per-page drill-down, bot reporting, query filters and CSV export
- Dashboard sign-in: SSO (OIDC) with DNS-verified site ownership per organization, or `QUERY_API_KEY` for self-hosters
- Email reports worker (weekly digest, anomaly alerts, configurable site name, URL and sender)
- `create-flarelytics` CLI and `setup.sh`, deploying the real worker
- Per-site article prefix for `top-pages-stories`
- Landing site, API docs and live stats page
- CI on every PR, release-please releases, Dependabot, private vulnerability reporting, GitHub Discussions

## Next

- **First release.** Merge the release-please PR, publish `@flarelytics/tracker` and `create-flarelytics` to npm, then update the docs that currently say "once published".
- **Dashboard deploy path for self-hosters.** The CLI deploys only the worker. Having it also deploy the dashboard and set `DASHBOARD_URL` and `COOKIE_DOMAIN` removes the manual steps in the README.
- **Unsubscribe links in email reports.** HMAC-signed URLs; the reports worker has no unsubscribe flow today.
- **Rate limiting on `/track`.** A per-origin throttle without an external dependency.
- **Custom date range** in the dashboard. It offers 7d, 30d and 90d today.
- **Public demo** at flarelytics.dev with snapshot data.
- **Migration guides** (Google Analytics, Plausible) and submissions to awesome-selfhosted and awesome-cloudflare.

## Later

- Goals and multi-step funnels (the current funnel is pageview to one event)
- Longer retention. Analytics Engine keeps about 90 days; archiving daily aggregates to R2 would lift that, and is the biggest gap against traditional analytics.
- Data export to JSON, scheduled exports
- Webhooks and Slack alerts for anomalies
- Cloudflare Zaraz managed component, so Cloudflare users can add the tracker without code
- A hosted tier, with Stripe billing and a multi-tenant config store, if there is demand
- GA4 importer
- Annotations on the timeline

## Parked

- **v1 schema migration.** Only the Kiiru pilot shipped (dual-emit to per-family datasets for the sites in `V1_EMIT_SITES`, plus the `loop-overview` query). The rest is paused. See [docs/archive/MIGRATION_PLAN.md](docs/archive/MIGRATION_PLAN.md) for the plan and what was removed.
- **D1 for site config.** KV covers site ownership and settings. Revisit if config needs relational queries.
- **API versioning with a `/v1/` path prefix.** The `v=1` query parameter is the versioned surface for now.

## Out of scope

- Session replay and heatmaps
- A/B testing
- Mobile SDKs
- HIPAA compliance
