#!/usr/bin/env bash
# Thin wrapper kept for compatibility — the real logic lives in scripts/deploy.mjs
# (cross-platform, idempotent, no prompts).   Same as:  npm run go
set -euo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null || { echo "Node.js 20+ is required (https://nodejs.org)" >&2; exit 1; }
exec node scripts/deploy.mjs "$@"
