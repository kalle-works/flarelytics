#!/usr/bin/env bash
set -euo pipefail

# -------------------------------------------------------
# Flarelytics Worker Setup
#
# Turns wrangler.toml.example into a deployed worker:
#   1. writes wrangler.toml (account id, origins, dataset name)
#   2. creates the SITE_CONFIG KV namespace and records its id
#   3. builds the tracker bundle the worker embeds
#   4. deploys, then sets the secrets
# -------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXAMPLE_FILE="$SCRIPT_DIR/wrangler.toml.example"
OUTPUT_FILE="$SCRIPT_DIR/wrangler.toml"

print_header() {
  echo ""
  echo "-------------------------------------------------------"
  echo "  $1"
  echo "-------------------------------------------------------"
}

print_step() {
  echo ""
  echo ">> $1"
}

# Escape a value for use in the replacement half of a sed s||| expression.
sed_escape() {
  printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'
}

# -------------------------------------------------------
# 1. Check prerequisites
# -------------------------------------------------------

print_header "Checking prerequisites"

check_cmd() {
  if ! command -v "$1" &>/dev/null; then
    echo "ERROR: '$1' is not available. Please install it and re-run."
    exit 1
  fi
  echo "  ok  $1"
}

check_cmd node
check_cmd npm
check_cmd npx
check_cmd openssl
check_cmd curl

# wrangler is a dev dependency of the workspace; npx runs the local copy.
if ! npx wrangler --version &>/dev/null; then
  echo "ERROR: 'wrangler' could not be invoked via npx. Run 'npm install' at the repo root first."
  exit 1
fi
echo "  ok  wrangler (via npx)"

if [[ ! -f "$EXAMPLE_FILE" ]]; then
  echo "ERROR: wrangler.toml.example not found at $EXAMPLE_FILE"
  exit 1
fi

# -------------------------------------------------------
# 2. Collect configuration
# -------------------------------------------------------

print_header "Configuration"

if [[ -f "$OUTPUT_FILE" ]]; then
  echo ""
  echo "  $OUTPUT_FILE already exists and will be overwritten."
  read -r -p "  Continue? [y/N]: " CONFIRM
  if [[ "$CONFIRM" != "y" && "$CONFIRM" != "Y" ]]; then
    echo "Aborted."
    exit 1
  fi
fi

echo ""
echo "  Find your Account ID at:"
echo "  dash.cloudflare.com -> any zone -> Overview sidebar"
echo ""
read -r -p "  Cloudflare Account ID: " CF_ACCOUNT_ID

if [[ -z "$CF_ACCOUNT_ID" ]]; then
  echo "ERROR: Account ID is required."
  exit 1
fi

echo ""
echo "  Comma-separated list of origins that will send events."
echo "  e.g. https://mysite.com,http://localhost:3000"
echo ""
read -r -p "  Allowed origins: " ALLOWED_ORIGINS

if [[ -z "$ALLOWED_ORIGINS" ]]; then
  echo "ERROR: At least one allowed origin is required."
  exit 1
fi

echo ""
echo "  Name of the Analytics Engine dataset the worker writes to."
echo "  Press Enter to accept the default."
echo ""
read -r -p "  Dataset name [flarelytics]: " DATASET_NAME
DATASET_NAME="${DATASET_NAME:-flarelytics}"

echo ""
echo "  A Cloudflare API token is needed so the worker can query Analytics Engine."
echo "  Required permissions: Account > Account Analytics > Read"
echo "  Create one at: dash.cloudflare.com/profile/api-tokens"
echo ""
read -r -s -p "  CF_API_TOKEN (input hidden): " CF_API_TOKEN
echo ""

if [[ -z "$CF_API_TOKEN" ]]; then
  echo "ERROR: CF_API_TOKEN is required."
  exit 1
fi

# -------------------------------------------------------
# 3. Generate wrangler.toml
# -------------------------------------------------------

print_header "Generating wrangler.toml"

sed \
  -e "s|^account_id = .*|account_id = \"$(sed_escape "$CF_ACCOUNT_ID")\"|" \
  -e "s|^dataset = \"flarelytics\"|dataset = \"$(sed_escape "$DATASET_NAME")\"|" \
  -e "s|^ALLOWED_ORIGINS = .*|ALLOWED_ORIGINS = \"$(sed_escape "$ALLOWED_ORIGINS")\"|" \
  -e "s|^DATASET_NAME = .*|DATASET_NAME = \"$(sed_escape "$DATASET_NAME")\"|" \
  "$EXAMPLE_FILE" > "$OUTPUT_FILE"

echo "  Written: $OUTPUT_FILE"

# -------------------------------------------------------
# 4. Create the SITE_CONFIG KV namespace
# -------------------------------------------------------

print_header "Creating KV namespace"

cd "$SCRIPT_DIR"

KV_OUTPUT="$(npx wrangler kv namespace create SITE_CONFIG)"
echo "$KV_OUTPUT"

# Wrangler prints the binding snippet with `id = "<32 hex chars>"` (or the JSON
# form `"id": "..."`); match the id field so an account id elsewhere in the
# output cannot be picked up.
KV_ID="$(printf '%s\n' "$KV_OUTPUT" | grep -oE '"?id"?[[:space:]]*[=:][[:space:]]*"[0-9a-f]{32}"' | grep -oE '[0-9a-f]{32}' | head -1 || true)"
if [[ -z "$KV_ID" ]]; then
  echo "ERROR: could not read the KV namespace id from the output above."
  echo "Set the id under [[kv_namespaces]] in $OUTPUT_FILE and run 'npm run deploy'."
  exit 1
fi

sed -i.bak "s|^id = \"your-kv-namespace-id-here\"|id = \"$KV_ID\"|" "$OUTPUT_FILE"
rm -f "$OUTPUT_FILE.bak"

if ! grep -q "^id = \"$KV_ID\"" "$OUTPUT_FILE"; then
  echo "ERROR: failed to write the KV namespace id into $OUTPUT_FILE."
  exit 1
fi
echo "  SITE_CONFIG namespace id written to wrangler.toml."

# -------------------------------------------------------
# 5. Build the tracker bundle and deploy
# -------------------------------------------------------

print_header "Building tracker"

npm --prefix "$SCRIPT_DIR/../tracker" run build

print_header "Deploying worker"

DEPLOY_OUTPUT="$(npx wrangler deploy 2>&1)"
echo "$DEPLOY_OUTPUT"

WORKER_URL="$(printf '%s\n' "$DEPLOY_OUTPUT" | grep -oE 'https://[A-Za-z0-9.-]+\.workers\.dev' | head -1 || true)"

# -------------------------------------------------------
# 6. Set secrets
# -------------------------------------------------------

print_header "Setting secrets"

put_secret() {
  printf '%s' "$2" | npx wrangler secret put "$1"
  echo "  $1 set."
}

# Never printed except QUERY_API_KEY, which the user needs for the dashboard.
QUERY_API_KEY="$(openssl rand -hex 16)"
VISITOR_SALT="$(openssl rand -hex 32)"
SESSION_SECRET="$(openssl rand -hex 32)"

put_secret QUERY_API_KEY "$QUERY_API_KEY"
put_secret VISITOR_SALT "$VISITOR_SALT"
put_secret SESSION_SECRET "$SESSION_SECRET"
put_secret CF_API_TOKEN "$CF_API_TOKEN"
put_secret CF_ACCOUNT_ID "$CF_ACCOUNT_ID"

# -------------------------------------------------------
# 7. Smoke test /health
# -------------------------------------------------------

print_header "Testing worker"

if [[ -z "$WORKER_URL" ]]; then
  echo "  Could not find the worker URL in the deploy output; skipping the health check."
  WORKER_URL="https://<your-worker>.workers.dev"
else
  HEALTH_URL="$WORKER_URL/health"
  print_step "Requesting $HEALTH_URL ..."

  HTTP_STATUS="$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 "$HEALTH_URL" || true)"

  if [[ "$HTTP_STATUS" == "200" ]]; then
    echo "  Status: $HTTP_STATUS"
    echo "  Response: $(curl -s --max-time 10 "$HEALTH_URL" || true)"
  else
    echo "  WARNING: Health check returned HTTP ${HTTP_STATUS:-000}"
    echo "  The worker may still be propagating. Check manually:"
    echo "  curl $HEALTH_URL"
  fi
fi

# -------------------------------------------------------
# 8. Summary
# -------------------------------------------------------

print_header "Setup complete"

echo ""
echo "  Worker URL:     $WORKER_URL"
echo "  QUERY_API_KEY:  $QUERY_API_KEY"
echo ""
echo "  Save the API key. It is not stored anywhere and will not be shown again."
echo ""
echo "-------------------------------------------------------"
echo "  Next step: add the tracking script to your site"
echo "-------------------------------------------------------"
echo ""
echo "  <script"
echo "    defer"
echo "    data-endpoint=\"$WORKER_URL\""
echo "    src=\"$WORKER_URL/tracker.js\""
echo "  ></script>"
echo ""
echo "  Then open the dashboard at https://flarelytics-dashboard.pages.dev"
echo "  and enter:"
echo "    Worker URL:  $WORKER_URL"
echo "    API Key:     $QUERY_API_KEY"
echo "    Site:        your-site-hostname.com"
echo ""
