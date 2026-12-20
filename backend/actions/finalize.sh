#!/usr/bin/env bash
# Finalize a job: mark done and upsert the library title with its release.
#
# usage: finalize.sh <job_id> <title_id> <title_name> <year> <release_name> \
#                    <file_base> <size_bytes> <has_subtitle true|false>
#
# Requires env: NOVA_WORKER_URL, NOVA_INTERNAL_SECRET
set -euo pipefail

J="$1"; T="$2"; N="$3"; Y="$4"; R="$5"; F="$6"; S="$7"; HS="$8"
if [ "$HS" = "true" ]; then HSJSON=true; else HSJSON=false; fi

BODY=$(jq -n \
  --arg j "$J" --arg t "$T" --arg n "$N" --argjson y "${Y:-0}" \
  --arg r "$R" --arg f "$F" --argjson s "${S:-0}" --argjson hs "$HSJSON" \
  '{jobId:$j, status:"done", stage:"finalize", progress:1, detail:"library updated",
    titleId:$t,
    title:{name:$n, year:$y, kind:"movie",
           releases:[{releaseName:$r, source:"knaben", sizeBytes:$s, seeders:0,
                      magnet:"", infohash:"", score:0, reasons:[],
                      file:$f, hasSubtitle:$hs}]}}')

SIG=$(printf '%s' "$BODY" \
  | openssl dgst -sha256 -hmac "$NOVA_INTERNAL_SECRET" -binary \
  | openssl base64 -A | tr '+/' '-_' | tr -d '=')

curl -fsS -X POST "$NOVA_WORKER_URL/internal/job-update" \
  -H "content-type: application/json" \
  -H "x-nova-signature: $SIG" \
  -d "$BODY"
echo ""
echo "finalized job $J -> title $T file $F"
