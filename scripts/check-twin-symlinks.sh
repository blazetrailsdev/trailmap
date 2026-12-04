#!/usr/bin/env bash
# Every symlink under rails/ that points into the trails app must have its
# target COPYed by rails/Dockerfile, or the twin image ships it dangling. The
# build passes and the container dies at boot (Errno::ENOENT on
# config/header-sections.json, 2026-12-04), so nothing short of a deploy sees it.
set -euo pipefail
cd "$(dirname "$0")/.."

copied="$(grep -E '^COPY ' rails/Dockerfile | grep -v -- '--from=')"
missing=0
while IFS= read -r link; do
  target="$(realpath -m --relative-to=. "$link")"
  case "$target" in rails/*) continue ;; esac
  covered=0
  for src in $(sed -E 's/^COPY +//; s/ +[^ ]+$//' <<<"$copied"); do
    src="${src%/}"
    if [ "$target" = "$src" ] || [[ "$target" == "$src"/* ]]; then covered=1; break; fi
  done
  if [ "$covered" -eq 0 ]; then
    echo "rails/Dockerfile copies nothing for $link -> $target" >&2
    missing=1
  fi
done < <(find rails -type l -not -path '*/node_modules/*')
[ "$missing" -eq 0 ] && echo "every rails/ symlink into the trails app has its target in the image"
exit "$missing"
