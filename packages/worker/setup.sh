#!/usr/bin/env bash
set -euo pipefail

# -------------------------------------------------------
# Flarelytics Worker Setup
#
# Deploys this checkout's worker with create-flarelytics, the same CLI that
# `npm create flarelytics` runs. All prompts, validation, KV and secret
# handling live in the CLI (packages/create-flarelytics).
#
# Usage: bash setup.sh [project-directory]
#   project-directory  where the deploy project (wrangler.toml + the prebuilt
#                      worker) is written. Default: packages/worker/self-host,
#                      which is gitignored. Run again to update the worker.
# -------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

if ! command -v node &>/dev/null || ! command -v npx &>/dev/null; then
  echo "ERROR: Node.js 22+ with npm is required."
  exit 1
fi

if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
  echo ">> Installing workspace dependencies"
  (cd "$REPO_ROOT" && npm install)
fi

echo ">> Building create-flarelytics (bundles this checkout's worker)"
(cd "$REPO_ROOT" && npx turbo run build --filter=create-flarelytics)

if [[ $# -eq 0 ]]; then
  set -- "$SCRIPT_DIR/self-host"
fi
exec node "$REPO_ROOT/packages/create-flarelytics/dist/index.js" "$@"
