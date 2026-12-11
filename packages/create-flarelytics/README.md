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

The CLI uploads the secrets in the same deploy as the code, then checks `GET /health`. At the end it prints the tracker snippet and the API key. The key is not stored anywhere else, so save it. If the run stops after the deploy started, the CLI still prints the key before it exits, because it may already be set on the worker.

SSO is not configured. A self-hosted worker uses the API key (`X-API-Key`).

## Updating

Run the CLI again with a newer version, pointing at the same directory:

```bash
npm create flarelytics@latest my-analytics
```

It swaps in the new `worker/index.js`, rebuilds `wrangler.toml` from the new template and deploys. It keeps your worker name, account, dataset, origins, KV namespace, routes, `workers_dev` setting and extra vars. Existing secrets, including your API key, are left alone. The CLI only adds secrets that the new worker needs and your worker doesn't have yet. If the CLI ships an older worker than the one deployed, it asks before downgrading.

To change the allowed origins, edit `ALLOWED_ORIGINS` in `wrangler.toml` and re-run, or run `npx wrangler deploy` in the directory.

From a checkout of the repository, `bash packages/worker/setup.sh` builds this CLI from the checkout and runs it.
