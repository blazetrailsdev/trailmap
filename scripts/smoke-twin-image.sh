#!/usr/bin/env bash
# Build the Rails twin's image the way dokku builds it, boot it, ask for /up.
#
#   ./scripts/smoke-twin-image.sh [tag]
#
# dokku's builder-dockerfile post-extract moves rails/Dockerfile to the context
# root, so BuildKit reads the root .dockerignore and no file beside
# rails/Dockerfile. `-f` with a name that has no `<name>.dockerignore` beside it
# reproduces that without touching the trails Dockerfile. Every twin build
# failed this way for five weeks, unseen, because nothing built this image
# (docs/deploy-rails.md, "Why the repo root is the build context").
set -euo pipefail
cd "$(dirname "$0")/.."

tag="${1:-trailmap-rails:ci}"
port="${SMOKE_TWIN_PORT:-18081}"
name="trailmap-rails-smoke-$$"
dockerfile="Dockerfile.twin-smoke-$$"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -f "$dockerfile"
}
trap cleanup EXIT

cp rails/Dockerfile "$dockerfile"
docker build -f "$dockerfile" -t "$tag" .
rm -f "$dockerfile"

# No database: /up answers without one, and the boot is what broke
# (Errno::ENOENT on a symlink the image shipped dangling).
docker run -d --name "$name" -p "127.0.0.1:$port:8080" \
  -e RAILS_ENV=production -e SECRET_KEY_BASE=smoke-twin-not-a-secret "$tag" >/dev/null
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:$port/up"; then
    echo "smoke-twin-image: $tag boots and answers /up"
    # lograge (rails/config/environments/production.rb). With no database the
    # page is a 500, and it is still one line. The second path matches no route,
    # and must still log why.
    curl -sS -o /dev/null --max-time 10 "http://127.0.0.1:$port/rfcs"
    curl -sS -o /dev/null --max-time 10 "http://127.0.0.1:$port/smoke/no/such/route"
    sleep 1
    log="$(docker logs "$name" 2>&1)"
    if [ "$(grep -cE 'method=GET path=/rfcs ' <<<"$log")" != 1 ] || grep -qE '(Started GET|Processing by|Completed [0-9]+) ' <<<"$log"; then
      echo "smoke-twin-image: GET /rfcs did not log as one lograge line" >&2
      tail -40 <<<"$log" >&2
      exit 1
    fi
    if ! grep -qF 'No route matches [GET] "/smoke/no/such/route"' <<<"$log"; then
      echo "smoke-twin-image: a routing error did not log its message" >&2
      tail -40 <<<"$log" >&2
      exit 1
    fi
    echo "smoke-twin-image: a request logs one lograge line, and a routing error its message"
    exit 0
  fi
  if [ "$(docker inspect "$name" --format '{{.State.Running}}')" != true ]; then break; fi
  sleep 1
done
echo "smoke-twin-image: $tag never answered /up" >&2
docker logs "$name" 2>&1 | tail -40 >&2
exit 1
