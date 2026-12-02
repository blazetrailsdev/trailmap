#!/usr/bin/env bash
# One real failed release on a preview app: the live half of
# scripts/smoke-release-alert.sh. docs/deploy.md, "The release-alert drill".
#
#   scripts/preview.sh up <pr> <sha>            the preview, serving <sha>
#   scripts/drill-release-alert.sh <pr> <sha>   then this
#   scripts/preview.sh down <pr>                and away again
#
# Pushes <sha> plus one hub migration that throws to trailmap-pr-<pr>, with
# production's mail settings, and the networks its release container joins,
# lent to the preview for the length of the run.
# Asserted: dokku refuses the deploy because the release task failed on that
# migration, bin/release did not report a mail it could not send, and the
# container that was serving before is the one serving after. Whether the mail
# ARRIVED is read in $EMAIL's inbox; nothing on the box can see that.
#
# The push goes straight to dokku, not through `preview.sh up`: a changed
# db/hub-migrate makes `up` stop the old container and re-copy the hub before
# it pushes, which is right for a preview and is not what production does.
#
# Runs on the box, as a user who can run dokku and docker, from a checkout that
# has <sha>. Nothing is committed to a branch or written to the working tree.
set -euo pipefail

PROD_APP=trailmap
DOKKU_HOST="${DOKKU_HOST:-dokku@localhost}"
MAIL_KEYS=(EMAIL SMTP_ADDRESS SMTP_PORT SMTP_USER_NAME SMTP_PASSWORD)
MARK="release-alert drill: this migration fails on purpose"

die() { echo "DRILL FAILED: $*" >&2; exit 1; }

[ $# -eq 2 ] || die "usage: $0 <pr> <sha>"
pr="$1"
[[ "$pr" =~ ^[0-9]+$ ]] || die "PR must be a number, got '$pr'"
sha="$(git rev-parse --verify --quiet "$2^{commit}")" || die "no commit $2 in this checkout"
app="$PROD_APP-pr-$pr"

containerId() { docker inspect "$app.web.1" --format '{{.Id}} {{.State.Running}}' 2>/dev/null || true; }
# The container itself, not the public name: that sits behind the SSO gate.
serves() {
  local ip
  ip="$(docker inspect "$app.web.1" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' | awk '{print $1}')"
  curl -fsS -o /dev/null --max-time 10 "http://$ip:8080/up"
}

before="$(containerId)"
[ "${before#* }" = true ] || die "$app.web.1 is not running; run scripts/preview.sh up $pr $sha first"
serves || die "$app does not answer /up before the drill"

log="$(mktemp)"
index="$(mktemp -u)"
lent=()
cleanup() {
  [ ${#lent[@]} -eq 0 ] || dokku config:unset --no-restart "$app" "${lent[@]}" >/dev/null || true
  dokku network:set "$app" attach-post-create >/dev/null || true
  rm -f "$log" "$index"
}
trap cleanup EXIT

# A preview has no mail settings, by design (docs/deploy.md, "What a preview
# may touch"). Lent for this run only, and taken back on any exit.
# Piped, export to import: a value given to `config:set` is an argument, and
# anyone on the box reads another user's arguments in `ps`.
keys="$(IFS='|'; echo "${MAIL_KEYS[*]}")"
mail="$(dokku config:export --format=envfile "$PROD_APP" | grep -E "^($keys)=" || true)"
# Both, or bin/release mails nobody and says nothing, and every assertion
# below would still hold.
for key in EMAIL SMTP_ADDRESS; do
  # Non-empty, quoted or bare: dokku quotes only the values that need it.
  grep -qE "^$key=(\"[^\"]|[^\"])" <<<"$mail" || die "$PROD_APP has no $key; bin/release would not try to mail"
done
mapfile -t lent < <(cut -d= -f1 <<<"$mail")
dokku config:import --no-restart "$app" - <<<"$mail" >/dev/null

# And the networks production's RELEASE container is on. That is
# `attach-post-create` alone: `attach-post-deploy` joins the web and worker
# containers after a deploy and never the release task's, so a relay that is a
# docker network alias (dokku.mail.default) resolves from a mailer and not from
# bin/release unless its network is listed there. DRILL_NETWORKS overrides
# what production has, to try a setting here before making it there.
read -r -a networks <<<"${DRILL_NETWORKS-$(dokku network:report "$PROD_APP" --network-attach-post-create | tr ',' ' ')}"
if [ ${#networks[@]} -eq 0 ]; then
  echo "==> $PROD_APP attaches its release container to no network (attach-post-create is empty)"
else
  echo "==> the release container joins: ${networks[*]}"
  dokku network:set "$app" attach-post-create "${networks[@]}" >/dev/null
fi

# <sha> with one more hub migration, as a commit no branch points at.
blob="$(git hash-object -w --stdin <<TS
import { Migration } from "@blazetrails/activerecord";

export class ReleaseAlertDrill extends Migration.get(8) {
  async up() {
    throw new Error("$MARK");
  }
}
TS
)"
export GIT_INDEX_FILE="$index"
git read-tree "$sha"
# Stamped now: trails, as Rails does, refuses a migration dated past tomorrow.
git update-index --add --cacheinfo "100644,$blob,db/hub-migrate/$(date -u +%Y%m%d%H%M%S)_release_alert_drill.ts"
tree="$(git write-tree)"
unset GIT_INDEX_FILE
broken="$(git commit-tree "$tree" -p "$sha" -m "drill: a hub migration that fails on purpose")"

echo "==> pushing $broken ($sha + a failing hub migration) to $app"
pushed=0
git push --force "$DOKKU_HOST:$app" "$broken:refs/heads/trunk" 2>&1 | tee "$log" || pushed=$?

grep -qF "$MARK" "$log" || die "the release task did not fail on the drill's migration; read the push output above"
[ "$pushed" -ne 0 ] || die "dokku accepted a deploy whose release task failed"
if grep -qF "bin/release: could not mail the failure" "$log"; then
  die "the release task failed as planned, and bin/release could not mail it; curl's reason is above"
fi
after="$(containerId)"
[ "$after" = "$before" ] || die "$app.web.1 was '$before' and is now '$after'"
serves || die "$app stopped answering /up"

echo "==> $app.web.1 is still ${before%% *}, and /up answers"
echo "==> dokku refused $broken. Now read the inbox: one mail to $(dokku config:get "$PROD_APP" EMAIL),"
echo "    '[trailmap] release task failed (exit N) at <rev>', containing: $MARK"
echo "==> $app's git ref and GIT_REV now name the refused commit: scripts/preview.sh down $pr (or up $pr $sha)"
