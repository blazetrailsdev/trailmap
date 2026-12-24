#!/usr/bin/env bash
# Cold-start boot smoke test.
#
# Installs a clean checkout from the registry, boots the server and
# requests a page. Three of the six framework bugs the boot probe found only
# appear from a cold start — a warm node_modules hides them — so this runs
# against `git archive` output, never the working tree's node_modules.
set -euo pipefail

# Required by name, first. Without it `bin/trails db:create` below fails much
# later, in Postgres's quoting of a nil name ("no implicit conversion of nil
# into String", "Couldn't create 'undefined' database"), because the `hub` entry
# of config/database.ts holds an undefined `url`.
: "${HUB_DATABASE_URL:?smoke-boot: HUB_DATABASE_URL must name a Postgres database this smoke may create}"

repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$repo" archive HEAD | tar -x -C "$work"

cd "$work"
pnpm install --frozen-lockfile
# The views build boots the app, and sqlite3 refuses to start with no file.
TASKS_DATABASE="${TASKS_DATABASE:-$work/views-build.db}" pnpm exec trails-tsc-views build --views app/views

# A DATABASE, because the deployment has one and a boot without one is not the
# boot being smoke-tested. Until the boot began
# refusing it, a database-less process came up, answered `/up` green and 500ed
# with `ConnectionNotDefined` on every page that reads a row — which is exactly
# what the deployed app did, unnoticed, because this probe asked for `/up` and
# `/` and neither reads a row.
#
# The rows are not the point here (the gate job is what runs against real
# content), so this is the schema and nothing else: trailmap owns the tasks
# migrations under db/migrate, so `db:create` + `db:migrate` produce a valid,
# empty tasks database to point TASKS_DATABASE at. They run in the TEST
# environment, whose primary is a plain scratch database: the served
# environments name `env.TASKS_DATABASE` with `databaseTasks: false`, and
# `db:migrate` skips such a database by design, so a recipe that relied on
# them would build nothing.
#
# `db:migrate` with no `--database` migrates BOTH of the environment's
# databases (config/database.ts): the SQLite primary below, and the `hub`
# Postgres one when HUB_DATABASE_URL is set, which it is in CI because
# `config/initializers/hub-database.ts` refuses to boot without it. That is
# also why there is no `--database` flag here — see the note on the CI step
# that prepares the hub schema.
trails="bin/trails"
TRAILS_ENV=test "$trails" db:create
TRAILS_ENV=test "$trails" db:migrate
export TASKS_DATABASE="$work/storage/test.sqlite3"
export TASKS_DIR="$work"

# PRODUCTION, laid out as the image is. The Dockerfile sets TRAILS_ENV=production
# and the framework honours it, so a boot in the default environment tests a
# server the deployment never runs: development mounts Vite, which serves
# `app/assets` off disk and needs no secret. Two deploys failed behind a green
# run of this script for exactly that reason — a container that hung on every
# request for want of `secret_key_base`, then pages with no stylesheet.
./scripts/build-assets.sh
export TRAILS_ENV=production NODE_ENV=production
export SECRET_KEY_BASE=smoke-boot-not-a-secret

port=8123
# Kept in a file as well as shown, for the log-format check below.
"$trails" server -b 127.0.0.1 -p "$port" > >(tee "$work/server.log") 2>&1 &
server=$!
# Wait for the server to actually exit before removing its tree. The Vite dev
# server writes into node_modules/.vite as it shuts down, so a `kill` followed
# straight by `rm -rf` loses the race and the script dies on "Directory not
# empty" AFTER every check has already passed — a green smoke test reported as
# a red job.
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; rm -rf "$work"' EXIT

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$port/up" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "smoke-boot: GET /up"
curl -fsS -o /dev/null "http://127.0.0.1:$port/up"

echo "smoke-boot: GET /"
curl -fsS "http://127.0.0.1:$port/" | grep -qi "<html"

# A page that READS A ROW. `/up` and `/` touch no model, so neither notices a
# process with no database connection — the shape that served the deployed
# 500s. This one selects, and an empty list is a rendered page like any other.
echo "smoke-boot: GET /rfcs"
curl -fsS "http://127.0.0.1:$port/rfcs" > "$work/rfcs.html"
grep -qi "<html" "$work/rfcs.html"

# lograge (config/environments/production.ts): one line for that request, and
# none of the framework's own. The line is written as the request ends, which can be
# just after curl has its response.
echo "smoke-boot: /rfcs logged one lograge line"
for _ in $(seq 1 10); do
  if grep -q "path=/rfcs " "$work/server.log"; then break; fi
  sleep 0.5
done
if [ "$(grep -cE '^method=GET path=/rfcs .*status=200 ' "$work/server.log")" != 1 ]; then
  echo "smoke-boot: GET /rfcs did not log exactly one lograge line" >&2
  exit 1
fi
if grep -E '^(Started|Processing by|Completed) ' "$work/server.log" >&2; then
  echo "smoke-boot: the framework's own request log is still on beside lograge" >&2
  exit 1
fi

echo "smoke-boot: a routing error still logs its message"
curl -sS -o /dev/null "http://127.0.0.1:$port/smoke/no/such/route"
for _ in $(seq 1 10); do
  if grep -qF 'No route matches [GET] "/smoke/no/such/route"' "$work/server.log"; then break; fi
  sleep 0.5
done
if ! grep -qF 'No route matches [GET] "/smoke/no/such/route"' "$work/server.log"; then
  echo "smoke-boot: GET /smoke/no/such/route did not log its routing error" >&2
  exit 1
fi

# Every asset the page asks for, fetched. A page whose stylesheet 404s still
# answers 200 with a body full of HTML, which is how the unstyled site passed.
echo "smoke-boot: the assets /rfcs links"
assets="$({ grep -oE '(href|src)="/vite/assets/[^"]+"' "$work/rfcs.html" || true; } | cut -d'"' -f2 | sort -u)"
if [ -z "$assets" ]; then
  echo "smoke-boot: /rfcs links no asset, so this check is testing nothing" >&2
  exit 1
fi
for asset in $assets; do
  echo "smoke-boot: GET $asset"
  curl -fsS -o /dev/null "http://127.0.0.1:$port$asset"
done

# The links are digest-stamped, and only that makes the year-long cache header
# production sends safe: a deploy's changed file must arrive under a new name.
echo "smoke-boot: the linked assets are digested and cached"
for asset in $assets; do
  if ! [[ "$asset" =~ -[A-Za-z0-9_-]{8}\.(css|js)$ ]]; then
    echo "smoke-boot: $asset is linked under an undigested name" >&2
    exit 1
  fi
  # Headers into a variable first: `grep -q` stops reading at its match, and
  # curl, still writing, then fails the pipe (curl: (23)) under pipefail.
  headers="$(curl -fsS -D - -o /dev/null "http://127.0.0.1:$port$asset")"
  if ! grep -qi '^cache-control: public, max-age=31556952' <<<"$headers"; then
    echo "smoke-boot: $asset is served without the long cache header" >&2
    exit 1
  fi
done

# EVERY built asset, byte for byte. A 200 is not the file: the framework once
# served any static file holding a non-ASCII byte re-encoded and cut off at the
# original length, and the fleet page's script answered 200 for days while
# failing to parse. Fixed in trails#8634 and vendored. Every file, not only the
# linked ones: `fleet-format.js` is reached by an `import` inside
# `dashboard.js`, which no page links.
#
# The assets hold non-ASCII characters on purpose (the pane dots, an em dash,
# the worker emoji), so this is a test of the framework and not of the files:
# were they pure ASCII it would pass over the bug it exists to catch. The
# check below fails if that ever becomes true again.
echo "smoke-boot: every built asset arrives intact"
checked=0
while IFS= read -r file; do
  asset="/vite/${file#public/vite/}"
  curl -fsS -o "$work/served-asset" "http://127.0.0.1:$port$asset"
  if ! cmp -s "$file" "$work/served-asset"; then
    echo "smoke-boot: $asset was not served as built:" >&2
    echo "  $(wc -c < "$file") bytes on disk, $(wc -c < "$work/served-asset") served" >&2
    cmp "$file" "$work/served-asset" >&2 || true
    exit 1
  fi
  checked=$((checked + 1))
done < <(find public/vite -type f ! -name '.gitkeep' ! -path '*/.vite/*' | sort)
if [ "$checked" -eq 0 ]; then
  echo "smoke-boot: no built asset to check, so this check is testing nothing" >&2
  exit 1
fi
if ! LC_ALL=C grep -rq $'[\x80-\xff]' public/vite; then
  echo "smoke-boot: no built asset holds a non-ASCII byte, so a server that" >&2
  echo "  corrupts them would pass the comparison above" >&2
  exit 1
fi
echo "smoke-boot: $checked assets intact"

# THE INVERSE, and the regression for the deployed 500 (#20). The application
# must REFUSE to boot when no database is configured, rather than come up and
# 500 on the first page that reads a row.
#
# This is a process-level boot, not a call to the exported function: it runs
# `config.ts`, so `Trails.initializeBang()` imports `config/initializers/*` in
# sorted order (Rails' `engine.rb:644-648`) and `loadServer()` then runs the
# `server` blocks they registered (trails#9375). A unit test that calls the
# function directly would keep passing if the initializer stopped being LOADED
# at boot, or stopped registering the check — the failures this asserts
# against.
#
# On the pre-fix initializer this step passes the boot and fails here, which is
# what makes it a regression rather than a restatement.
echo "smoke-boot: a boot with no TASKS_DATABASE must refuse"
if env -u TASKS_DATABASE -u TASKS_DIR pnpm exec tsx scripts/boot-probe.ts \
     > "$work/no-database-boot.log" 2>&1; then
  echo "smoke-boot: the application booted with no database configured" >&2
  echo "  It would answer /up green and 500 on every page that reads a row." >&2
  exit 1
fi
# The framework's `active_record.initialize_database` raises it: the served
# environments name `env.TASKS_DATABASE`, so there is no file to open.
if ! grep -qE "TASKS_DATABASE is not set|No database file specified" "$work/no-database-boot.log"; then
  echo "smoke-boot: the boot failed, but not for the missing database:" >&2
  tail -20 "$work/no-database-boot.log" >&2
  exit 1
fi

# FORGERY PROTECTION on the fleet page's controls. `/fleet/control/*` forwards
# to ringo, which can merge pull requests, with nothing but the viewer's
# session to say who is asking. What stops another site posting to it is the
# framework's forgery protection, switched on at boot by the 8.0 defaults
# (`config/application.ts`). That switch is not something a controller test can
# see, so it is asserted here, on the boot the deployment runs.
#
# No ringo is configured in this boot, so a request that gets PAST the
# protection is answered 503 by the action itself; one that does not is a 422.
echo "smoke-boot: a control POST without the page's token must be refused"
jar="$work/cookies"
curl -fsS -c "$jar" "http://127.0.0.1:$port/dashboard" > "$work/dashboard.html"
token="$({ grep -oE '<meta name="csrf-token" content="[^"]+"' "$work/dashboard.html" || true; } | cut -d'"' -f4)"
if [ -z "$token" ]; then
  echo "smoke-boot: /dashboard carries no CSRF token for its controls" >&2
  exit 1
fi
control() {
  curl -s -o /dev/null -w '%{http_code}' -b "$jar" -X POST \
    -H 'Content-Type: application/json' -d '{}' "$@" \
    "http://127.0.0.1:$port/fleet/control/merge-pr"
}
expect_status() {
  if [ "$2" != "$3" ]; then
    echo "smoke-boot: $1: expected $2, got $3" >&2
    exit 1
  fi
}
expect_status "a control POST with no token" 422 "$(control)"
expect_status "a control POST with the token from another origin" 422 \
  "$(control -H "X-CSRF-Token: $token" -H 'Origin: https://evil.example')"
expect_status "a control POST with the token from this origin" 503 \
  "$(control -H "X-CSRF-Token: $token" -H "Origin: http://127.0.0.1:$port")"

# The same protection on the settings form's PATCH. The repository named here
# does not exist, so a request that gets PAST the protection is the 404
# `loadRepository` answers; one refused by it is a 422 before that runs.
settings() {
  curl -s -o /dev/null -w '%{http_code}' -b "$jar" -X PATCH \
    -d 'repository_setting[wiki_enabled]=0' "$@" \
    "http://127.0.0.1:$port/blazetrailsdev/no-such-repo/settings"
}
expect_status "a settings PATCH with no token" 422 "$(settings)"
expect_status "a settings PATCH with the token from this origin" 404 \
  "$(settings -H "X-CSRF-Token: $token" -H "Origin: http://127.0.0.1:$port")"

# THE SOCKET'S ORIGIN CHECK, as the deployment sees it. `/fleet/socket` refuses
# a handshake whose `Origin` is not this site's base URL. Behind nginx the
# request arrives as plain HTTP for the public HTTPS hostname, so that
# comparison is only right if the framework builds the base URL from `Host`
# and `X-Forwarded-Proto`. If it did not, every real handshake would be a 404
# and the page would sit empty with nothing to say why.
#
# No ringo is configured here, so a handshake that PASSES the check is answered
# 503 by the next line of the action; one that fails it is a 404.
echo "smoke-boot: the socket accepts its own origin behind a TLS proxy, and no other"
socket_status() {
  curl -s -o /dev/null -w '%{http_code}' \
    -H 'Host: trailmap.example' -H 'X-Forwarded-Proto: https' "$@" \
    "http://127.0.0.1:$port/fleet/socket"
}
expect_status "a handshake from the site's own https origin" 503 \
  "$(socket_status -H 'Origin: https://trailmap.example')"
expect_status "a handshake from another origin" 404 \
  "$(socket_status -H 'Origin: https://evil.example')"
expect_status "a handshake naming the http form of the origin" 404 \
  "$(socket_status -H 'Origin: http://trailmap.example')"
expect_status "a handshake with no origin" 404 "$(socket_status)"

# THE PANE PAGE and the relay it polls. A production boot that 500s on either
# would otherwise pass: nothing above asks for them.
echo "smoke-boot: /panes/<n> renders, and refuses what is not a pane number"
page_status() {
  curl -s -o "$work/page.html" -w '%{http_code}' "http://127.0.0.1:$port$1"
}
expect_status "/panes/42" 200 "$(page_status /panes/42)"
if ! grep -q 'data-screen-path="/fleet/pane/42/screen"' "$work/page.html"; then
  echo "smoke-boot: /panes/42 does not name its screen relay" >&2
  exit 1
fi
expect_status "/panes/4x" 404 "$(page_status /panes/4x)"
expect_status "/fleet/pane/4x/screen" 400 "$(page_status /fleet/pane/4x/screen)"

# ONE JSON ENDPOINT: the API ringo and the CLI read, over the migrated database.
echo "smoke-boot: GET /stories.json"
expect_status "/stories.json" 200 "$(page_status /stories.json)"
if ! node -e 'if (!Array.isArray(JSON.parse(require("fs").readFileSync(0, "utf8")))) throw 0' < "$work/page.html"; then
  echo "smoke-boot: /stories.json is not a JSON array" >&2
  exit 1
fi

# THE SECRET. A production process with no `secret_key_base` must never look
# healthy, because a healthy answer is what lets dokku swap it in.
#
# Nothing in this application enforces that, on purpose. The framework reads
# the secret while building each request and raises; what the server does with
# that raise is the framework's to get right (today `Handler.Node` answers
# nothing at all — trails story
# `node-handler-leaves-the-request-open-when-the-app-raises` — where Rails'
# servers answer 500). Either is unhealthy, so this asserts the outcome and
# not the mechanism: it passes on the hang and will pass on the 500.
echo "smoke-boot: a production server with no SECRET_KEY_BASE must not answer /up"
nosecret_port=8124
# Something already on the port would answer for this server, so nothing below
# would reach it. Refuse to run the check rather than pass it for the wrong reason.
free=0
curl -sS -o /dev/null -m 5 "http://127.0.0.1:$nosecret_port/up" 2>/dev/null || free=$?
if [ "$free" != 7 ]; then
  echo "smoke-boot: port $nosecret_port is already in use" >&2
  exit 1
fi
env -u SECRET_KEY_BASE -u SECRET_KEY_BASE_DUMMY \
  "$trails" server -b 127.0.0.1 -p "$nosecret_port" > "$work/no-secret.log" 2>&1 &
nosecret=$!
trap 'kill "$server" "$nosecret" 2>/dev/null || true; wait "$server" "$nosecret" 2>/dev/null || true; rm -rf "$work"' EXIT
# A process that has EXITED is not a server that failed to answer. It is
# acceptable only if it says the secret is why (a framework that refuses the
# boot outright is as unhealthy as one that hangs); a crash for any other
# reason — an import error, the port in use — would otherwise pass the `curl`
# below for the wrong reason.
nosecret_died() {
  if grep -q "secret_key_base" "$work/no-secret.log"; then
    echo "smoke-boot: it refused to start, naming the secret"
    return 0
  fi
  echo "smoke-boot: the server with no secret died, and not for the secret:" >&2
  tail -20 "$work/no-secret.log" >&2
  exit 1
}

# Wait for an HTTP-level outcome. The banner ("=> Trails <version> application
# starting ...") is printed BEFORE the bind, as Rails' server command prints
# its own, so it proves nothing about the socket, and Handler.Node says nothing
# once bound. So ask the port: curl exit 7 is "nothing listening yet", and
# retried while this process lives. Any other exit means the connection was
# made, and the port was free before this server started, so "did not answer"
# means the request reached THIS server and went unanswered or was refused.
listening=""
answer=7
for _ in $(seq 1 60); do
  if ! kill -0 "$nosecret" 2>/dev/null; then nosecret_died; listening=refused; break; fi
  answer=0
  curl -fsS -o /dev/null -m 5 "http://127.0.0.1:$nosecret_port/up" 2>/dev/null || answer=$?
  if [ "$answer" != 7 ]; then listening=1; break; fi
  sleep 1
done
if [ -z "$listening" ]; then
  echo "smoke-boot: the server with no secret never started listening:" >&2
  tail -20 "$work/no-secret.log" >&2
  exit 1
fi
if [ "$listening" != refused ] && [ "$answer" = 0 ]; then
  echo "smoke-boot: production answered /up green with no secret_key_base" >&2
  echo "  dokku would deploy it, and every signed cookie would be unverifiable." >&2
  exit 1
fi
# It did not answer green. If answering KILLED it, that has to be for the
# secret too: a crash on the first request for another reason is no evidence
# about the secret.
if [ "$listening" != refused ] && ! kill -0 "$nosecret" 2>/dev/null; then nosecret_died; fi
kill "$nosecret" 2>/dev/null || true

# And the positive half through the same path, so the probe is proven to be
# capable of booting at all — an always-failing probe would pass the check
# above for the wrong reason.
echo "smoke-boot: a boot WITH a database must succeed"
pnpm exec tsx scripts/boot-probe.ts | grep -q "boot-probe: booted"

echo "smoke-boot: ok"
