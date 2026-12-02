#!/usr/bin/env bash
# Run bin/release against a local SMTP sink and prove its failure mail.
#
#   ./scripts/smoke-release-alert.sh
#
# bin/release mails with curl, and requires STARTTLS only when it sends
# credentials. The first sink is mailpit with a certificate made here and
# handed to curl through CURL_CA_BUNDLE. Asserted: a failing task's status
# comes back unchanged and its last lines arrive in one mail; a passing task
# exits 0 and sends nothing; a mail sent with credentials arrives too. A second
# sink offers no STARTTLS, as production's relay does not: mail without
# credentials reaches it, and mail with credentials is refused by curl rather
# than sent in the clear.
set -euo pipefail

name="trailmap-release-alert-$$"
dir="$(mktemp -d)"
SMTP_PORT="${SMTP_PORT:-1025}"
API_PORT="${API_PORT:-8025}"
PLAIN_SMTP_PORT="${PLAIN_SMTP_PORT:-1026}"
PLAIN_API_PORT="${PLAIN_API_PORT:-8026}"
cleanup() {
  docker rm -f "$name" "$name-plain" >/dev/null 2>&1 || true
  rm -rf "$dir"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext subjectAltName=DNS:localhost -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
chmod a+r "$dir"/*.pem
docker run -d --name "$name" -p 127.0.0.1:${SMTP_PORT}:1025 -p 127.0.0.1:${API_PORT}:8025 \
  -v "$dir":/certs:ro -e MP_SMTP_TLS_CERT=/certs/cert.pem -e MP_SMTP_TLS_KEY=/certs/key.pem \
  -e MP_SMTP_REQUIRE_STARTTLS=true -e MP_SMTP_AUTH_ACCEPT_ANY=true axllent/mailpit:v1.21 >/dev/null
for _ in $(seq 1 30); do
  if curl -fs http://127.0.0.1:$API_PORT/api/v1/messages >/dev/null; then break; fi
  sleep 1
done

count() { curl -fs http://127.0.0.1:$API_PORT/api/v1/messages | jq .total; }
run() {
  env EMAIL=ops@example.test SMTP_ADDRESS=localhost SMTP_PORT=$SMTP_PORT GIT_REV=smoke123 \
    CURL_CA_BUNDLE="$dir/cert.pem" bin/release "$@"
}

status=0
run sh -c 'for i in $(seq 1 60); do echo line $i; done; echo last words >&2; exit 7' || status=$?
[ "$status" = 7 ] || { echo "smoke-release-alert: failing task exited $status, not 7" >&2; exit 1; }
for _ in $(seq 1 10); do [ "$(count)" = 1 ] && break; sleep 1; done
[ "$(count)" = 1 ] || { echo "smoke-release-alert: expected one mail, have $(count)" >&2; exit 1; }
body="$(curl -fs http://127.0.0.1:$API_PORT/api/v1/message/latest | jq -r '.Subject + "\n" + .Text')"
for want in "release task failed (exit 7) at smoke123" "last words" "line 60"; do
  grep -qF "$want" <<<"$body" || { echo "smoke-release-alert: mail lacks '$want':" >&2; echo "$body" >&2; exit 1; }
done
headers="$(curl -fs http://127.0.0.1:$API_PORT/api/v1/message/latest/headers)"
for want in Date Message-Id; do
  jq -e --arg h "$want" 'to_entries | any(.key | ascii_downcase == ($h | ascii_downcase))' <<<"$headers" >/dev/null ||
    { echo "smoke-release-alert: mail has no $want header" >&2; exit 1; }
done
jq -r 'to_entries[] | select(.key | ascii_downcase == "message-id") | .value[]' <<<"$headers" | grep -qE '^<[0-9]+\.[0-9]+@example\.test>$' ||
  { echo "smoke-release-alert: Message-ID is not bin/release's own: $headers" >&2; exit 1; }
# bin/release runs the task as `"$@" 2>&1`, one pipe, so a task writing in
# order arrives in order: 61 lines, and the last 40 start at "line 22".
grep -qx "line 22" <<<"$body" || { echo "smoke-release-alert: mail lacks line 22" >&2; exit 1; }
if grep -qx "line 21" <<<"$body"; then
  echo "smoke-release-alert: mail has more than the last 40 lines" >&2; exit 1
fi

run sh -c 'echo fine' || { echo "smoke-release-alert: a passing task failed" >&2; exit 1; }
sleep 2
[ "$(count)" = 1 ] || { echo "smoke-release-alert: a passing task sent mail" >&2; exit 1; }
# With credentials, the branch an external provider takes: --ssl-reqd --user.
status=0
SMTP_USER_NAME=ops SMTP_PASSWORD=secret run sh -c 'echo signed words; exit 5' || status=$?
[ "$status" = 5 ] || { echo "smoke-release-alert: credentialed failing task exited $status, not 5" >&2; exit 1; }
for _ in $(seq 1 10); do [ "$(count)" = 2 ] && break; sleep 1; done
[ "$(count)" = 2 ] || { echo "smoke-release-alert: a mail sent with credentials did not arrive" >&2; exit 1; }
curl -fs http://127.0.0.1:$API_PORT/api/v1/message/latest | jq -r .Text | grep -qF "signed words" ||
  { echo "smoke-release-alert: the credentialed mail lacks the task's output" >&2; exit 1; }

docker run -d --name "$name-plain" -p 127.0.0.1:${PLAIN_SMTP_PORT}:1025 -p 127.0.0.1:${PLAIN_API_PORT}:8025 \
  axllent/mailpit:v1.21 >/dev/null
for _ in $(seq 1 30); do
  if curl -fs http://127.0.0.1:$PLAIN_API_PORT/api/v1/messages >/dev/null; then break; fi
  sleep 1
done
plainCount() { curl -fs http://127.0.0.1:$PLAIN_API_PORT/api/v1/messages | jq .total; }
runPlain() {
  env EMAIL=ops@example.test SMTP_ADDRESS=localhost SMTP_PORT=$PLAIN_SMTP_PORT GIT_REV=smoke123 "$@" \
    bin/release sh -c 'echo plain words; exit 3'
}

status=0
runPlain SMTP_USER_NAME=ops SMTP_PASSWORD=secret 2>"$dir/refused" || status=$?
cat "$dir/refused" >&2
[ "$status" = 3 ] || { echo "smoke-release-alert: a refused mail changed the status to $status" >&2; exit 1; }
# Refused BY CURL, for want of STARTTLS: an empty sink alone would also be what
# a bin/release that never tried to mail leaves behind.
for want in "curl: (64)" "bin/release: could not mail the failure"; do
  grep -qF "$want" "$dir/refused" || { echo "smoke-release-alert: the refusal lacks '$want'" >&2; exit 1; }
done
sleep 2
[ "$(plainCount)" = 0 ] || { echo "smoke-release-alert: credentials went to a relay without STARTTLS" >&2; exit 1; }

status=0
runPlain || status=$?
[ "$status" = 3 ] || { echo "smoke-release-alert: failing task exited $status, not 3" >&2; exit 1; }
for _ in $(seq 1 10); do [ "$(plainCount)" = 1 ] && break; sleep 1; done
[ "$(plainCount)" = 1 ] || { echo "smoke-release-alert: a relay without STARTTLS got $(plainCount) mails, not 1" >&2; exit 1; }
curl -fs http://127.0.0.1:$PLAIN_API_PORT/api/v1/message/latest | jq -r .Text | grep -qF "plain words" ||
  { echo "smoke-release-alert: the plain relay's mail lacks the task's output" >&2; exit 1; }
echo "smoke-release-alert: ok"
