#!/usr/bin/env bash
# Turns each new line of nginx's <app>-upstream-error.log into a Bugsink event.
#
#   scripts/upstream-error-bugsink.sh <app>        run once (what cron runs)
#   scripts/upstream-error-bugsink.sh --crontab    the entry to install
#   scripts/upstream-error-bugsink.sh --self-test  envelope and state, no network
#
# nginx answers a stalled app with its own 502/503/504 and logs each to
# /var/log/nginx/<app>-upstream-error.log (nginx.conf.sigil). The app never saw
# the request, so its Sentry SDK reports nothing. Host nginx cannot resolve
# bugsink.web and Bugsink's public URL is behind SSO, so the envelope is posted
# from a throwaway curl container on the dokku `fleet` network, with the same
# SENTRY_DSN the app uses (`dokku config:get <app> SENTRY_DSN`).
#
# "<inode> <byte offset>" already handled is kept in $STATE_DIR/<app>.offset; a
# new inode, or a log smaller than the offset, was rotated and is read from 0.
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
  line="$(sed -E 's/\?[^ "]*//g' <<<"$line")"
  local timestamp=""
  [[ -n "$when" ]] && timestamp="$(date -u -d "$(sed -E 's#/# #g; s#:# #' <<<"$when")" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || true)"
  local id
  id="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  jq -cn --arg dsn "$dsn" --arg id "$id" '{dsn: $dsn, event_id: $id}'
  jq -cn '{type: "event"}'
  jq -cn --arg id "$id" --arg app "$app" --arg line "$line" --arg ip "$ip" \
    --arg when "$when" --arg method "$method" --arg path "$path" \
    --arg status "${status:-upstream}" --arg agent "$agent" --arg ts "$timestamp" '{
      event_id: $id, platform: "other", level: "error", logger: "nginx",
      server_name: $app,
      message: {formatted: "nginx \($status) \($method) \($path): upstream did not answer"},
      fingerprint: ["nginx-upstream-error", $status],
      tags: {status: $status, source: "upstream-error.log"},
      request: {method: $method, url: $path, headers: {"User-Agent": $agent}},
      extra: {line: $line, logged_at: $when, client: $ip}
    } + (if $ts == "" then {} else {timestamp: $ts} end)'
}

# http://<key>@<host>/<project>  ->  "<base>/api/<project>/envelope/ <key>"
dsnTarget() {
  local dsn="$1" re='^(https?)://([^@:]+)(:[^@]*)?@([^/]+)/(.+)$'
  [[ "$dsn" =~ $re ]] || { echo "bad SENTRY_DSN" >&2; return 1; }
  echo "${BASH_REMATCH[1]}://${BASH_REMATCH[4]}/api/${BASH_REMATCH[5]}/envelope/ ${BASH_REMATCH[2]}"
}

# The HTTP status Bugsink answered, or 000 when it could not be reached.
# Reads the envelope on stdin. Replaced by the self-test.
post() {
  docker run --rm -i --network fleet "$CURL_IMAGE" -sS -o /dev/null -w '%{http_code}' \
    -X POST "$url" \
    -H "Content-Type: application/x-sentry-envelope" \
    -H "X-Sentry-Auth: Sentry sentry_version=7, sentry_key=$key, sentry_client=trailmap-upstream/1" \
    --data-binary @- || true
}

dsnFor() { dokku config:get "$1" SENTRY_DSN; }

forward() {
  local app="$1" log="$LOG_DIR/$1-upstream-error.log"
  [[ -f "$log" ]] || return 0
  mkdir -p "$STATE_DIR"
  # One run at a time: a 504 storm can outlast the minute, and a second run
  # reading the same offset would post every line twice.
  exec 9>"$STATE_DIR/$app.lock"
  flock -n 9 || return 0
  local dsn url key
  dsn="$(dsnFor "$app")"
  read -r url key < <(dsnTarget "$dsn")
  local state="$STATE_DIR/$app.offset" inode seenInode="" offset=0 size
  inode="$(stat -c %i "$log")"
  read -r seenInode offset 2>/dev/null <"$state" || true
  [[ "$seenInode" == "$inode" ]] || offset=0
  size="$(stat -c %s "$log")"
  ((size < offset)) && offset=0
  ((size == offset)) && return 0
  # The offset advances after each line handled; `read` fails on a last line
  # with no newline, so a line nginx is still writing waits for the next run.
  # Unreachable (curl's 000, or no code at all when docker itself failed), 429
  # or 5xx stops the run and the line is retried next minute; any other 4xx is
  # a line Bugsink will never take, logged and skipped so it cannot wedge the
  # rest.
  local line code
  while IFS= read -r line; do
    if [[ -n "$line" ]]; then
      code="$(envelope "$line" "$app" "$dsn" | url="$url" key="$key" post)"
      [[ "$code" =~ ^[0-9]{3}$ ]] || code=000
      if [[ "$code" == 000 || "$code" == 429 || "$code" == 5* ]]; then
        echo "bugsink answered ${code}; retrying from offset $offset next run" >&2
        return 1
      elif [[ "$code" != 2* ]]; then
        echo "bugsink refused a line with ${code}; skipped: ${line:0:200}" >&2
      fi
    fi
    offset=$((offset + ${#line} + 1))
    echo "$inode $offset" >"$state"
  done < <(tail -c "+$((offset + 1))" "$log" | head -c "$((size - offset))")
  exec 9>&-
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
  [[ "$(sed -n 3p <<<"$out" | jq -r .timestamp)" == 2026-12-01T15:00:00Z ]]
  [[ "$(sed -n 3p <<<"$out" | jq -r .event_id | wc -c)" == 33 ]]
  [[ "$(dsnTarget "$dsn")" == "http://bugsink.web:8000/api/4/envelope/ abc123" ]]
  local q='1.2.3.4 - - [01/Dec/2026:10:00:00 -0500] "GET /a?token=s3cret HTTP/1.1" 504 1 "https://x/cb?code=r3fer" "x"'
  out="$(envelope "$q" trailmap "$dsn" | sed -n 3p)"
  [[ "$(jq -r .request.url <<<"$out")" == /a ]]
  if grep -qE 's3cret|r3fer' <<<"$out"; then echo "query string leaked" >&2; return 1; fi
  [[ "$(envelope garbage trailmap "$dsn" | sed -n 3p | jq -r '.extra.line + (.timestamp // "none")')" == garbagenone ]]

  # The state machine, against a stub Bugsink that answers from $answers.
  local dir
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' RETURN
  LOG_DIR="$dir/log" STATE_DIR="$dir/state"
  mkdir -p "$LOG_DIR"
  local log="$LOG_DIR/app-upstream-error.log" sent="$dir/sent"
  dsnFor() { echo "http://abc123@bugsink.web:8000/4"; }
  post() {
    jq -r '.request.url // empty' >>"$sent"
    local code
    code="$(head -1 "$dir/answers")"; sed -i 1d "$dir/answers"
    [[ "$code" == none ]] || echo "${code:-200}"
  }
  entry() { echo "1.1.1.1 - - [01/Dec/2026:10:00:00 -0500] \"GET $1 HTTP/1.1\" 504 1 \"-\" \"a\""; }
  offsetIs() { [[ "$(cut -d' ' -f2 "$STATE_DIR/app.offset")" == "$1" ]]; }
  sentAre() { [[ "$(paste -sd, "$sent" 2>/dev/null)" == "$1" ]]; : >"$sent"; }
  : >"$dir/answers"

  { entry /é; entry /two; printf 'partial'; } >"$log"
  forward app
  sentAre /é,/two
  offsetIs $(($(stat -c %s "$log") - 7))
  forward app
  sentAre ""
  printf ' line\n' >>"$log"
  forward app
  sentAre ""   # the completed line is posted; it does not parse, so it has no url
  offsetIs "$(stat -c %s "$log")"

  { entry /retry; entry /after; } >>"$log"
  echo 503 >"$dir/answers"
  if forward app 2>/dev/null; then echo "a 503 must stop the run" >&2; return 1; fi
  sentAre /retry
  forward app
  sentAre /retry,/after

  entry /docker-down >>"$log"
  local before
  before="$(cut -d' ' -f2 "$STATE_DIR/app.offset")"
  echo none >"$dir/answers"
  if forward app 2>/dev/null; then echo "no status code must stop the run" >&2; return 1; fi
  offsetIs "$before"
  sentAre /docker-down
  forward app
  sentAre /docker-down

  { entry /poison; entry /next; } >>"$log"
  echo 400 >"$dir/answers"
  forward app 2>/dev/null
  sentAre /poison,/next
  offsetIs "$(stat -c %s "$log")"

  mv "$log" "$log.1"
  for p in /r1 /r2 /r3 /r4 /r5 /r6 /r7 /r8 /r9; do entry "$p"; done >"$log"
  forward app
  sentAre /r1,/r2,/r3,/r4,/r5,/r6,/r7,/r8,/r9

  entry /locked >>"$log"
  exec 8>"$STATE_DIR/app.lock"; flock 8
  ( forward app )
  exec 8>&-
  sentAre ""
  forward app
  sentAre /locked
  echo "self-test ok"
}

if [[ "${1:-}" == --self-test ]]; then selfTest; exit; fi
if [[ "${1:-}" == --crontab ]]; then
  echo "* * * * * $(cd "$(dirname "$0")/.." && pwd)/scripts/upstream-error-bugsink.sh trailmap"
  exit
fi

forward "${1:?usage: $0 <app>}"
