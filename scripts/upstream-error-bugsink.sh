#!/usr/bin/env bash
# Turns each new line of nginx's <app>-upstream-error.log into a Bugsink event.
#
#   scripts/upstream-error-bugsink.sh <app>        run once (what cron runs)
#   scripts/upstream-error-bugsink.sh --crontab    the entry to install
#   scripts/upstream-error-bugsink.sh --self-test  envelope shape, no network
#
# nginx answers a stalled app with its own 502/503/504 and logs each to
# /var/log/nginx/<app>-upstream-error.log (nginx.conf.sigil). The app never saw
# the request, so its Sentry SDK reports nothing. Host nginx cannot resolve
# bugsink.web and Bugsink's public URL is behind SSO, so the envelope is posted
# from a throwaway curl container on the dokku `fleet` network, with the same
# SENTRY_DSN the app uses (`dokku config:get <app> SENTRY_DSN`).
#
# The byte offset already sent is kept in $STATE_DIR/<app>.offset; a log
# smaller than that offset was rotated and is read from the start.
set -euo pipefail
export LC_ALL=C

CURL_IMAGE="${CURL_IMAGE:-curlimages/curl:8.11.1}"
STATE_DIR="${STATE_DIR:-/var/lib/trailmap-upstream-error}"
LOG_DIR="${LOG_DIR:-/var/log/nginx}"

# One combined-format access line in, one envelope out. $1 line, $2 app, $3 dsn.
envelope() {
  local line="$1" app="$2" dsn="$3"
  local re='^([^ ]+) [^ ]+ [^ ]+ \[([^]]+)\] "([A-Z]+) ([^ ]+) [^"]*" ([0-9]{3}) [0-9-]+ "[^"]*" "([^"]*)"'
  local ip="" when="" method="" path="" status="" agent=""
  if [[ "$line" =~ $re ]]; then
    ip="${BASH_REMATCH[1]}" when="${BASH_REMATCH[2]}" method="${BASH_REMATCH[3]}"
    path="${BASH_REMATCH[4]}" status="${BASH_REMATCH[5]}" agent="${BASH_REMATCH[6]}"
  fi
  path="${path%%\?*}"
  line="$(sed -E 's/(\"[A-Z]+ [^ ?"]*)\?[^ "]*/\1/' <<<"$line")"
  local id
  id="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  jq -cn --arg dsn "$dsn" --arg id "$id" '{dsn: $dsn, event_id: $id}'
  jq -cn '{type: "event"}'
  jq -cn --arg id "$id" --arg app "$app" --arg line "$line" --arg ip "$ip" \
    --arg when "$when" --arg method "$method" --arg path "$path" \
    --arg status "${status:-upstream}" --arg agent "$agent" '{
      event_id: $id, platform: "other", level: "error", logger: "nginx",
      server_name: $app,
      message: {formatted: "nginx \($status) \($method) \($path): upstream did not answer"},
      fingerprint: ["nginx-upstream-error", $status],
      tags: {status: $status, source: "upstream-error.log"},
      request: {method: $method, url: $path, headers: {"User-Agent": $agent}},
      extra: {line: $line, logged_at: $when, client: $ip}
    }'
}

# http://<key>@<host>/<project>  ->  "<base>/api/<project>/envelope/ <key>"
dsnTarget() {
  local dsn="$1" re='^(https?)://([^@:]+)(:[^@]*)?@([^/]+)/(.+)$'
  [[ "$dsn" =~ $re ]] || { echo "bad SENTRY_DSN" >&2; return 1; }
  echo "${BASH_REMATCH[1]}://${BASH_REMATCH[4]}/api/${BASH_REMATCH[5]}/envelope/ ${BASH_REMATCH[2]}"
}

selfTest() {
  local dsn="http://abc123@bugsink.web:8000/4"
  local line='10.0.0.9 - - [01/Dec/2026:10:00:00 -0500] "GET /rfcs HTTP/1.1" 504 562 "-" "curl/8.5"'
  local out
  out="$(envelope "$line" trailmap "$dsn")"
  [[ "$(sed -n 1p <<<"$out" | jq -r .dsn)" == "$dsn" ]]
  [[ "$(sed -n 1p <<<"$out" | jq -r .event_id)" == "$(sed -n 3p <<<"$out" | jq -r .event_id)" ]]
  [[ "$(sed -n 2p <<<"$out" | jq -r .type)" == event ]]
  [[ "$(sed -n 3p <<<"$out" | jq -r .tags.status)" == 504 ]]
  [[ "$(sed -n 3p <<<"$out" | jq -r .request.url)" == /rfcs ]]
  [[ "$(sed -n 3p <<<"$out" | jq -r .event_id | wc -c)" == 33 ]]
  [[ "$(dsnTarget "$dsn")" == "http://bugsink.web:8000/api/4/envelope/ abc123" ]]
  local q='1.2.3.4 - - [01/Dec/2026:10:00:00 -0500] "GET /a?token=s3cret HTTP/1.1" 504 1 "-" "x"'
  out="$(envelope "$q" trailmap "$dsn" | sed -n 3p)"
  [[ "$(jq -r .request.url <<<"$out")" == /a ]]
  ! grep -q s3cret <<<"$out"
  [[ "$(envelope garbage trailmap "$dsn" | sed -n 3p | jq -r .extra.line)" == garbage ]]
  echo "self-test ok"
}

if [[ "${1:-}" == --self-test ]]; then selfTest; exit; fi
if [[ "${1:-}" == --crontab ]]; then
  echo "* * * * * $(cd "$(dirname "$0")/.." && pwd)/scripts/upstream-error-bugsink.sh trailmap"
  exit
fi

app="${1:?usage: $0 <app>}"
log="$LOG_DIR/$app-upstream-error.log"
[[ -f "$log" ]] || exit 0
mkdir -p "$STATE_DIR"
# One run at a time: a 504 storm can outlast the minute, and a second run
# reading the same offset would post every line twice.
exec 9>"$STATE_DIR/$app.lock"
flock -n 9 || exit 0
dsn="$(dokku config:get "$app" SENTRY_DSN)"
read -r url key < <(dsnTarget "$dsn")
# The state is "<inode> <offset>": a new inode is a rotated log, read from 0
# however large it has already grown.
state="$STATE_DIR/$app.offset"
inode="$(stat -c %i "$log")"
read -r seenInode offset 2>/dev/null <"$state" || true
[[ "${seenInode:-}" == "$inode" ]] || offset=0
size="$(stat -c %s "$log")"
((size < offset)) && offset=0
# Stop after the last newline: a line nginx is still writing waits for the next run.
size=$((offset + $(tail -c "+$((offset + 1))" "$log" | head -c "$((size - offset))" |
  perl -0777 -ne 'print rindex($_, "\n") + 1')))
((size == offset)) && exit 0

# The offset advances after each line Bugsink accepts, so a failure resends
# only the line that failed.
while IFS= read -r line; do
  if [[ -n "$line" ]]; then
    envelope "$line" "$app" "$dsn" | docker run --rm -i --network fleet "$CURL_IMAGE" \
      -fsS -o /dev/null -X POST "$url" \
      -H "Content-Type: application/x-sentry-envelope" \
      -H "X-Sentry-Auth: Sentry sentry_version=7, sentry_key=$key, sentry_client=trailmap-upstream/1" \
      --data-binary @-
  fi
  offset=$((offset + ${#line} + 1))
  echo "$inode $offset" >"$state"
done < <(LC_ALL=C tail -c "+$((offset + 1))" "$log" | head -c "$((size - offset))")
