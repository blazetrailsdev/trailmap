# Sourced by scripts/deploy.sh and scripts/check-image-layers.sh.

# Whether image <have> is built on image <want>: its layers begin with every
# one of <want>'s. A `FROM <want>` wrapper passes; an unrelated build of the
# same Dockerfile does not, because its layers carry different digests.
imageHasLayersOf() {
  local want have
  want="$(docker image inspect "$1" --format '{{range .RootFS.Layers}}{{.}} {{end}}' 2>/dev/null)" || return 1
  have="$(docker image inspect "$2" --format '{{range .RootFS.Layers}}{{.}} {{end}}' 2>/dev/null)" || return 1
  [ -n "$want" ] && [ "${have#"$want"}" != "$have" ]
}
