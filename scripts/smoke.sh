#!/usr/bin/env bash
# Drive the booted QA stack the way a person would, end to end: sign-in, the
# JSON API, an export through the worker, its mail and its download.
#   scripts/smoke.sh http://localhost:3000
set -euo pipefail
base=${1:-http://localhost:3000}
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
fail() { echo "smoke: $*" >&2; exit 1; }

code=$(curl -s -o /dev/null -w '%{http_code}' "$base/up")
[ "$code" = 200 ] || fail "/up answered $code"
want=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$(dirname "$0")/../package.json")
health=$(curl -s "$base/up")
[ "$health" = "{\"status\":\"ok\",\"version\":\"$want\"}" ] || fail "/up answered $health, not version $want"

code=$(curl -s -o /dev/null -w '%{http_code}' -d 'email=owner@taskboard.test&password=wrong-password' "$base/signin")
[ "$code" = 401 ] || fail "a wrong password answered $code, not 401"

where=$(curl -s -c "$jar" -o /dev/null -w '%{redirect_url}' -d 'email=owner@taskboard.test&password=owner-password-1' "$base/signin")
[ "$where" = "$base/tasks" ] || fail "signing in went to '$where', not /tasks"
curl -s -b "$jar" "$base/tasks" | grep -q '3 open, 1 done' || fail "/tasks does not count the seeded tasks"

body=$(curl -s "$base/api/tasks")
[ "$body" = '{"error":"unauthorized"}' ] || fail "/api/tasks without a token answered $body"
curl -s -H 'Authorization: Bearer tb_qa_owner_token' "$base/api/tasks?status=done" | grep -q 'Book the room for the planning day' || fail "the API does not list the done task"

curl -s -b "$jar" -o /dev/null -X POST "$base/exports"
for _ in $(seq 1 30); do
  curl -s -b "$jar" "$base/exports" | grep -q '<td>Ready</td>' && break
  sleep 1
done
link=$(curl -s -b "$jar" "$base/exports" | grep -o '/exports/[0-9]*/download' | head -1)
[ -n "$link" ] || fail "the export never became ready"
curl -s -b "$jar" "$base$link" | head -1 | grep -qx 'id,title,status,due_on,notes' || fail "the download is not the CSV"
curl -s "$base/mailpit/api/v1/search?query=subject:%22Your%20task%20export%20is%20ready%22" | grep -q 'owner@taskboard.test' || fail "no export mail reached the catcher"

echo "smoke: sign-in, API, export, mail and download all work"
