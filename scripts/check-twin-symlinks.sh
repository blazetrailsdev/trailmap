#!/usr/bin/env bash
# Every symlink under rails/ that points into the trails app must resolve in
# the twin image. rails/Dockerfile keeps the repo's shape under /app (the app is
# /app/rails), so a link's target <path> resolves only when a COPY puts it at
# /app/<path>. Otherwise the build passes and the container dies at boot
# (Errno::ENOENT on config/header-sections.json, 2026-12-04).
#
#   scripts/check-twin-symlinks.sh              check rails/Dockerfile
#   scripts/check-twin-symlinks.sh --self-test  prove it still catches both
#                                               failures: no COPY, wrong place
set -euo pipefail
cd "$(dirname "$0")/.."

# One `<src> <dest>` pair per source of each COPY from the build context.
# Continuation lines are joined, flags dropped; JSON-form COPY is refused
# rather than misread.
copyPairs() {
  sed -e ':a' -e '/\\$/{N;s/\\\n/ /;ba}' "$1" | grep -E '^COPY ' | while read -r -a words; do
    args=()
    for w in "${words[@]:1}"; do
      case "$w" in
        --from=*) continue 2 ;;
        --*) ;;
        *) args+=("$w") ;;
      esac
    done
    if [[ "${args[0]:-}" == \[* ]]; then
      echo "check-twin-symlinks: JSON-form COPY is not understood: ${words[*]}" >&2
      return 1
    fi
    dest="${args[-1]}"
    for src in "${args[@]:0:${#args[@]}-1}"; do echo "${src%/} $dest"; done
  done
}

# Does a COPY of <src> to <dest> put <target> at /app/<target>?
places() {
  local target="$1" src="$2" dest="$3"
  [ "$target" = "$src" ] || [[ "$target" == "$src"/* ]] || return 1
  [ "${dest%/}" = "/app/$src" ] && return 0
  # A FILE copied into a directory keeps its basename. A directory never does:
  # COPY copies its contents, trailing slash or not, so a directory source
  # must name its own path.
  [ -f "$src" ] && [[ "$dest" == */ ]] && [ "${dest%/}" = "/app/$(dirname "$src")" ] && return 0
  return 1
}

check() {
  local dockerfile="$1" pairs missing=0
  pairs="$(copyPairs "$dockerfile")"
  while IFS= read -r link; do
    target="$(realpath -m --relative-to=. "$link")"
    case "$target" in rails/*) continue ;; esac
    ok=0
    while read -r src dest; do
      if places "$target" "$src" "$dest"; then ok=1; break; fi
    done <<<"$pairs"
    if [ "$ok" -eq 0 ]; then
      echo "$dockerfile puts nothing at /app/$target for $link" >&2
      missing=1
    fi
  done < <(find rails -type l -not -path '*/node_modules/*')
  return "$missing"
}

if [ "${1:-}" = --self-test ]; then
  fixture="$(mktemp)"
  trap 'rm -f "$fixture"' EXIT
  sed '/header-sections/d' rails/Dockerfile >"$fixture"
  if check "$fixture" 2>/dev/null; then echo "self-test: a missing COPY passed" >&2; exit 1; fi
  sed 's#^COPY config/header-sections.json .*#COPY config/header-sections.json /app/rails/config/#' rails/Dockerfile >"$fixture"
  if check "$fixture" 2>/dev/null; then echo "self-test: a COPY to the wrong place passed" >&2; exit 1; fi
  sed 's#^COPY app/assets/ /app/app/assets/#COPY app/assets /app/app/#' rails/Dockerfile >"$fixture"
  if check "$fixture" 2>/dev/null; then echo "self-test: a directory COPYed to its parent passed" >&2; exit 1; fi
  sed 's#^COPY config/header-sections.json .*#COPY --chown=1000:1000 --link \\\n  config/header-sections.json /app/config/header-sections.json#' rails/Dockerfile >"$fixture"
  check "$fixture" || { echo "self-test: a flagged, continued COPY failed" >&2; exit 1; }
  echo "self-test: caught a missing COPY, a misplaced file and a misplaced directory, and read a flagged, continued one"
  exit 0
fi

check rails/Dockerfile
echo "every rails/ symlink into the trails app resolves in the twin image"
