# create-flarelytics

Deploys a self-hosted [Flarelytics](https://flarelytics.dev) worker to your own Cloudflare account.

```bash
npm create flarelytics@latest my-analytics
```

The package ships a prebuilt copy of the Flarelytics worker. Every CLI version deploys exactly the worker it was built with.

## Prerequisites

- Node.js 22 or newer
- A Cloudflare account with Workers enabled and a `workers.dev` subdomain
- A Cloudflare API token with **Account > Account Analytics > Read**, created at <https://dash.cloudflare.com/profile/api-tokens>. The worker uses it to query your data.

You don't need to install wrangler. The CLI runs a pinned wrangler version through `npm exec`, and offers to run `wrangler login` if you aren't logged in.

## What it asks

- The Cloudflare account to use, if your login has more than one
- Worker name (default `flarelytics`)
- Analytics Engine dataset name (default `flarelytics`)
- The origins of your sites, comma-separated, for example `https://mysite.com,https://www.mysite.com`
- The API token. It is checked against the Analytics Engine SQL API before anything is created.

## What it creates

In your Cloudflare account:

- A Worker with the name you chose, on `workers.dev`
- A KV namespace titled `<worker name>-SITE_CONFIG`. An existing namespace with that title is reused.
- Analytics Engine bindings for your dataset and the worker's pilot datasets. Cloudflare creates the datasets on their first write.
- Worker secrets: `QUERY_API_KEY`, `VISITOR_SALT` and `SESSION_SECRET` (random), plus `CF_API_TOKEN` and `CF_ACCOUNT_ID`

On your disk, a project directory with:

- `wrangler.toml`, with the same bindings as the worker's `wrangler.toml.example`
- `worker/index.js`, the prebuilt worker, deployed as is (`no_bundle = true`)
- `deployment.json`, the deployed worker version and URL
- `package.json`, an empty private package, unless the directory already has one. It stops npm from picking up a `package.json`, `.npmrc` or `node_modules` from a parent directory.
- `.gitignore` with a `pending-api-key` line. If the directory already has a `.gitignore`, the line is added to it.

The CLI uploads the secrets in the same deploy as the code, then checks `GET /health`. At the end it prints the tracker snippet and the API key. You see the key only this once, and after that it isn't stored anywhere, so save it.

Until that final print, the CLI also keeps the new key in `pending-api-key` in the project directory. On macOS and Linux only you can read the file (mode 0600). On Windows it gets the directory's default permissions. If the run stops after the upload has started (an error, Ctrl-C, a closed terminal), the CLI stops wrangler and prints the key before it exits. Run the CLI again in the same directory. It asks the worker whether the saved key still works, shows it one more time if it does, and deletes the file. If the worker rejects the key, the CLI warns you and deletes the file.

SSO is not configured. A self-hosted worker uses the API key: `X-API-Key` for scripts, and the same key to sign in to the dashboard.

## The dashboard

The CLI deploys the worker only. To use the dashboard, build it against your worker and deploy it to Cloudflare Pages (steps in the [README](https://github.com/kalle-works/flarelytics#4-deploy-the-dashboard)), then add two vars to the project's `wrangler.toml` and run the CLI again, or run `npx wrangler deploy` in the project directory:

```toml
[vars]
DASHBOARD_URL = "https://app.yoursite.com"   # the dashboard's http(s) URL
COOKIE_DOMAIN = "yoursite.com"               # shared parent domain
```

`SESSION_SECRET` is already set by the CLI. Serve the worker and the dashboard from subdomains of one domain, for example `api.yoursite.com` (add a `[[routes]]` entry with `custom_domain = true`; the CLI keeps routes) and `app.yoursite.com`. On different sites, such as `workers.dev` and `pages.dev`, Safari and Chrome with third-party cookies blocked drop the session cookie and sign-in fails. Without `DASHBOARD_URL`, sign-in answers 503.

## Updating

Run the CLI again with a newer version, pointing at the same directory:

```bash
npm create flarelytics@latest my-analytics
```

It swaps in the new `worker/index.js`, rebuilds `wrangler.toml` from the new template and deploys. It keeps your worker name, account, dataset, origins, KV namespace, routes, `workers_dev` setting and extra vars. It leaves existing secrets alone, including your API key, and only adds secrets that the new worker needs and your worker doesn't have yet. If the CLI ships an older worker than the one deployed, it asks before downgrading.

To change the allowed origins, edit `ALLOWED_ORIGINS` in `wrangler.toml` and re-run, or run `npx wrangler deploy` in the directory. Signed in with the API key, you can also add and remove sites in the dashboard.

From a checkout of the repository, `bash packages/worker/setup.sh` builds this CLI from the checkout and runs it.
