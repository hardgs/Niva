#!/usr/bin/env bash
# Report job progress from the GitHub Actions runner back to the Worker.
#
# usage: report.sh <job_id> <stage> <status> <progress> <detail> [error]
#
# Requires env: NOVA_WORKER_URL, NOVA_INTERNAL_SECRET
set -euo pipefail

JOB_ID="$1"; STAGE="$2"; STATUS="$3"; PROGRESS="$4"; DETAIL="$5"; ERROR="${6:-}"

BODY=$(jq -n \
  --arg j "$JOB_ID" --arg s "$STAGE" --arg st "$STATUS" \
  --argjson p "$PROGRESS" --arg d "$DETAIL" --arg e "$ERROR" \
  '{jobId:$j, stage:$s, status:$st, progress:$p, detail:$d, error:$e}')

SIG=$(printf '%s' "$BODY" \
  | openssl dgst -sha256 -hmac "$NOVA_INTERNAL_SECRET" -binary \
  | openssl base64 -A | tr '+/' '-_' | tr -d '=')

curl -fsS -X POST "$NOVA_WORKER_URL/internal/job-update" \
  -H "content-type: application/json" \
  -H "x-nova-signature: $SIG" \
  -d "$BODY" > /dev/null
echo "reported: $STAGE/$STATUS $PROGRESS $DETAIL"
