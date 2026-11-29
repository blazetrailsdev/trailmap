#!/usr/bin/env bash
# CI test for deploy.sh's layer check (scripts/lib/image-layers.sh): a
# `FROM base` wrapper is accepted, a separate build of the same Dockerfile is
# refused.
set -euo pipefail
. "$(dirname "$0")/lib/image-layers.sh"

dir="$(mktemp -d)"
tag="trailmap-layers-$$"
trap 'docker image rm -f "$tag-base" "$tag-wrap" "$tag-other" >/dev/null 2>&1 || true; rm -rf "$dir"' EXIT

mkdir -p "$dir/base" "$dir/wrap"
printf 'FROM busybox:1.36\nARG nonce\nRUN echo "$nonce" > /built\n' > "$dir/base/Dockerfile"
printf 'FROM %s\nRUN echo wrapped > /wrapped\n' "$tag-base" > "$dir/wrap/Dockerfile"

docker build -q --no-cache --build-arg nonce=one -t "$tag-base" "$dir/base" >/dev/null
docker build -q -t "$tag-wrap" "$dir/wrap" >/dev/null
docker build -q --no-cache --build-arg nonce=two -t "$tag-other" "$dir/base" >/dev/null

failed=0
check() {
  if [ "$1" = "$2" ]; then echo "ok: $3"; else echo "FAIL: $3" >&2; failed=1; fi
}
imageHasLayersOf "$tag-base" "$tag-wrap" && r=pass || r=refuse
check "$r" pass "a FROM wrapper carries the base's layers"
imageHasLayersOf "$tag-base" "$tag-base" && r=pass || r=refuse
check "$r" pass "the base image itself passes"
imageHasLayersOf "$tag-base" "$tag-other" && r=pass || r=refuse
check "$r" refuse "an unrelated build of the same Dockerfile is refused"
imageHasLayersOf "$tag-base" "no-such-image-$$" && r=pass || r=refuse
check "$r" refuse "a missing image is refused"
exit "$failed"
