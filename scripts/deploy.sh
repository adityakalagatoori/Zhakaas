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

for tool in sam python; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: '$tool' not found on PATH" >&2
    exit 1
  fi
done

if [[ ! -f "$TEMPLATE" || ! -f "$CONFIG" ]]; then
  echo "error: $TEMPLATE or $CONFIG missing" >&2
  exit 1
fi

echo "==> Validating template (offline lint)"
sam validate --template "$TEMPLATE" --lint

echo "==> Building"
sam build --template-file "$TEMPLATE" --config-file "$CONFIG" --config-env "$ENV_NAME"

echo "==> Deploying stage: $ENV_NAME"
# Stage and AlertEmail are passed together, since a CLI override replaces the whole list.
# The alert address is not written to disk.
sam deploy \
  --config-file "$CONFIG" \
  --config-env "$ENV_NAME" \
  --parameter-overrides "Stage=$ENV_NAME" "AlertEmail=$ALERT_EMAIL"

echo "==> Done. Stack outputs:"
sam list stack-outputs --config-file "$CONFIG" --config-env "$ENV_NAME" --output table
