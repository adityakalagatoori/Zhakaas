#!/usr/bin/env bash
# Validate, build and deploy the SpareSetu stack with SAM.
#
# Usage (from the repo root):
#   ALERT_EMAIL=ops@example.com scripts/deploy.sh [dev|prod]
#
# Reads infra/samconfig.toml. Secrets and the alert address are never printed.
# AWS credentials come from the standard AWS CLI/SAM chain (environment or profile).

set -euo pipefail

ENV_NAME="${1:-dev}"
case "$ENV_NAME" in
  dev|prod) ;;
  *) echo "usage: $0 [dev|prod]" >&2; exit 2 ;;
esac

if [[ -z "${ALERT_EMAIL:-}" ]]; then
  echo "error: set ALERT_EMAIL to the alerts and budget address (value not printed)" >&2
  exit 2
fi
if ! [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+$ ]]; then
  echo "error: ALERT_EMAIL is not a valid address" >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

TEMPLATE="infra/template.yaml"
CONFIG="infra/samconfig.toml"

# Git Bash does not resolve Windows launchers such as sam.cmd by bare name, so try each name.
SAM_BIN=""
for cand in sam sam.cmd sam.exe; do
  if command -v "$cand" >/dev/null 2>&1; then SAM_BIN="$cand"; break; fi
done
if [[ -z "$SAM_BIN" ]]; then
  echo "error: 'sam' (SAM CLI) not found on PATH" >&2
  exit 1
fi
if ! command -v python >/dev/null 2>&1; then
  echo "error: 'python' not found on PATH" >&2
  exit 1
fi

if [[ ! -f "$TEMPLATE" || ! -f "$CONFIG" ]]; then
  echo "error: $TEMPLATE or $CONFIG missing" >&2
  exit 1
fi

echo "==> Validating template (offline lint)"
"$SAM_BIN" validate --template "$TEMPLATE" --lint

echo "==> Building"
"$SAM_BIN" build --template-file "$TEMPLATE" --config-file "$CONFIG" --config-env "$ENV_NAME"

echo "==> Deploying stage: $ENV_NAME"
# Stage and AlertEmail are passed together, since a CLI override replaces the whole list.
# The alert address is not written to disk.
"$SAM_BIN" deploy \
  --config-file "$CONFIG" \
  --config-env "$ENV_NAME" \
  --parameter-overrides "Stage=$ENV_NAME" "AlertEmail=$ALERT_EMAIL"

echo "==> Done. Stack outputs:"
"$SAM_BIN" list stack-outputs --config-file "$CONFIG" --config-env "$ENV_NAME" --output table
