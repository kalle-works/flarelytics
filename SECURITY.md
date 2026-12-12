# Security Policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: [report a vulnerability](https://github.com/kalle-works/flarelytics/security/advisories/new). Don't open a public issue or discussion for a security problem.

Include what you found, how to reproduce it, and which package and version it affects. We acknowledge reports within 48 hours and aim to ship a fix for confirmed vulnerabilities within 7 days. The advisory stays private until a fix is released, and we credit you in it if you want.

## Supported versions

Only the latest release of each package gets security fixes. Packages are released from `main`, so upgrading means redeploying the latest worker (see [UPGRADING.md](UPGRADING.md)).

## Scope

In scope:

- The worker (`packages/worker`), including the query API, `/track`, the session and SSO code, and `/admin/sites`
- The deploy CLI (`packages/create-flarelytics`)
- The tracking script (`packages/tracker`)
- The email reports worker (`packages/email-reports`)

The dashboard and the landing site are static sites. The dashboard holds no secrets: it talks to the worker with a session cookie. Reports about how it handles that cookie or where it sends requests are in scope.

## Design

- No cookies or persistent identifiers on visitors. The only cookie is the dashboard session cookie (`__Secure-fl_session`), which is signed and set after sign-in.
- Visitor hashes are HMAC-SHA256 of IP, user agent, site and date, keyed with a secret. They rotate daily and can't be reversed without the key.
- Raw IP addresses are not stored.
- Bots are classified before data is written.
- `/query` needs either a session for a site the user's organization owns or the `X-API-Key` header. `/track` checks the request origin against the allowlist, or takes the API key for server-side events.
- Mutations from a dashboard session must come from the dashboard's origin (`DASHBOARD_URL`).
