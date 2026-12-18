#!/usr/bin/env bash
# Usage: scripts/push_to_github.sh <repo-url>
# Adds the given URL as "origin" (if origin is missing) and pushes main with upstream.
# No URL or credential is stored in this script; pass the URL as the argument.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "Usage: $0 <repo-url>" >&2
  echo "Example: $0 https://github.com/<owner>/<repo>.git" >&2
  exit 1
fi

REPO_URL="$1"
cd "$(dirname "$0")/.."

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Not a git repository: $(pwd)" >&2
  exit 1
fi

if git remote get-url origin >/dev/null 2>&1; then
  echo "Remote 'origin' already exists: $(git remote get-url origin)"
else
  git remote add origin "$REPO_URL"
  echo "Added remote 'origin' -> $REPO_URL"
fi

git push -u origin main
