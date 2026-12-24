#!/usr/bin/env bash
# Puts one released version on the server: api, refresh and web together, because they share code.
#
#   SEATFINDER_HOST=user@server SEATFINDER_PATH=/path/to/checkout bash scripts/deploy.sh 1.1.0
#
# Rolling back is the same command with the older version. See deploy/README.md.
set -euo pipefail

usage() {
  echo "deploy: $1" >&2
  echo "usage: SEATFINDER_HOST=user@server SEATFINDER_PATH=/path/to/checkout bash scripts/deploy.sh <version>" >&2
  exit 2
}

version=${1:-}
version=${version#v}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || usage "give a released version such as 1.1.0"
[ -n "${SEATFINDER_HOST:-}" ] || usage "SEATFINDER_HOST is not set"
[ -n "${SEATFINDER_PATH:-}" ] || usage "SEATFINDER_PATH is not set"

args=$(printf '%q ' "$version" "$SEATFINDER_PATH" "$SEATFINDER_HOST" \
  "${SEATFINDER_PROJECT:-deploy}" "${SEATFINDER_HEALTH_TIMEOUT:-120}")

# Git Bash would otherwise rewrite the server path into a Windows one.
export MSYS_NO_PATHCONV=1

status=0
ssh "$SEATFINDER_HOST" "bash -s -- $args" <<'REMOTE' || status=$?
set -euo pipefail

IMAGE=ghcr.io/miloli-git/auscinema-seatfinder
HISTORY=.deployed
# Compose reads this file by itself, so a plain `docker compose up` on the server stays on the release.
PIN=docker-compose.override.yml
PIN_MARK="# Written by scripts/deploy.sh"
WATCH_SECONDS=30

say() { echo "deploy: $*"; }

compose() { docker compose -p "$project" "$@"; }

is_version() { [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]]; }

last_deployed() { if [ -f "$HISTORY" ]; then tail -n 1 "$HISTORY"; fi; }

# A release version, or commit:<sha> when the images were built by hand. Empty when nothing runs.
running() {
  local id image
  id=$(compose ps -q api 2>/dev/null) || true
  [ -n "$id" ] || return 0
  image=$(docker inspect --format '{{.Config.Image}}' "$id")
  if [[ $image == "$IMAGE-api:"* ]] && is_version "${image##*:}"; then
    echo "${image##*:}"
  else
    echo "commit:$(git rev-parse HEAD)"
  fi
}

# What each service says about itself. The API is asked through Caddy, so its route is covered too.
read_reports() {
  api=$(compose exec -T web wget -qO- http://127.0.0.1:8080/healthz 2>/dev/null |
    sed -n 's/.*"version":"\([^"]*\)".*/\1/p') || api=
  web=$(compose exec -T web wget -qO- http://127.0.0.1:8080/ 2>/dev/null |
    sed -n 's/.*<meta name="version" content="\([^"]*\)".*/\1/p') || web=
  refresh=$(compose exec -T refresh node -p 'require("/app/package.json").version' 2>/dev/null) || refresh=
}

# /catalog reads the database and calls no cinema chain.
all_report() {
  read_reports
  [ "$api" = "$1" ] && [ "$web" = "$1" ] && [ "$refresh" = "$1" ] &&
    compose exec -T web wget -qO /dev/null http://127.0.0.1:8080/catalog 2>/dev/null
}

inspect_all() { docker inspect --format "$1" $(compose ps -aq api refresh web) 2>/dev/null; }

# A crashing worker answers between restarts, so its start time has to stay the same as well.
is_steady() {
  local format='{{.Id}} {{.State.Status}} {{.State.StartedAt}}' before
  all_report "$1" && before=$(inspect_all "$format") || return 1
  [ "$(grep -c ' running ' <<<"$before")" -eq 3 ] || return 1
  sleep "$WATCH_SECONDS"
  all_report "$1" && [ "$(inspect_all "$format")" = "$before" ]
}

wait_until_healthy() {
  local deadline=$((SECONDS + timeout))
  until is_steady "$version"; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 2
  done
}

# An override file the owner wrote. Compose reads only one, so ours must not compete with it.
own_override() {
  local file
  for file in {docker-,}compose.override.{yml,yaml}; do
    if [ -f "$file" ] && ! grep -qF "$PIN_MARK" "$file"; then
      echo "$file"
      return
    fi
  done
}

pin_version() {
  local own service
  own=$(own_override)
  if [ -n "$own" ]; then
    [ "$own" = "$PIN" ] || rm -f "$PIN"
    say "$own is yours, so $version is not pinned. Apply .env changes with this script, not a plain docker compose up" >&2
    return
  fi
  {
    echo "$PIN_MARK. Keeps every service on the deployed release. Delete it to build from source."
    echo "services:"
    for service in api refresh ingester watcher web; do
      echo "  $service:"
      # Without the reset, --build would put this checkout's code under the release's name.
      echo "    build: !reset null"
      if [ "$service" = web ]; then echo "    image: $IMAGE-web:$version"; else echo "    image: $IMAGE-api:$version"; fi
    done
  } >"$PIN"
}

# The checkout may already name versioned images while older hand-built ones run. Give those the
# name it asks for, or the way back would look for images that do not exist.
keep_hand_built() {
  local service id
  git show HEAD:deploy/docker-compose.yml | grep -F SEATFINDER_VERSION >/dev/null || return 0
  for service in api web; do
    id=$(compose ps -q "$service")
    [ -n "$id" ] || continue
    docker tag "$(docker inspect --format '{{.Image}}' "$id")" "$IMAGE-$service:local-$project" ||
      stop_unchanged "the running $service image could not be kept"
  done
}

# Keeps the last version known to work, so a repeated failure never offers itself as the way back.
record_running() {
  local current=$1
  [ -n "$current" ] && [ "$current" != "$version" ] && [ "$current" != "$(last_deployed)" ] || return 0
  if is_version "$current"; then
    is_steady "$current" || return 0
  elif [ -s "$HISTORY" ] && git describe --exact-match --tags --match 'v*' HEAD >/dev/null 2>&1; then
    # An earlier deploy stopped half way: this commit is not what the running images came from.
    return 0
  else
    keep_hand_built
  fi
  echo "$current" >>"$HISTORY"
}

print_rollback() {
  local target settings unpin=
  target=$(grep -vxF "$version" "$HISTORY" 2>/dev/null | tail -n 1) || true
  if [ -z "$target" ]; then
    say "there is no earlier version on this server to go back to" >&2
    return
  fi
  say "to roll back, run:" >&2
  if is_version "$target"; then
    settings=$(printf 'SEATFINDER_HOST=%q SEATFINDER_PATH=%q' "$host" "$path")
    [ "$project" = deploy ] || settings+=$(printf ' SEATFINDER_PROJECT=%q' "$project")
    echo "  $settings bash scripts/deploy.sh $target" >&2
  else
    [ -n "$(own_override)" ] || unpin="rm -f deploy/$PIN && "
    printf "  ssh %q '%s'\n" "$host" "cd $(printf %q "$path") && ${unpin}git checkout --detach ${target#commit:} && cd deploy && docker compose -p $project up -d --no-deps --no-build api refresh web" >&2
  fi
}

get_image() {
  local name=$IMAGE-$1:$version
  if docker image inspect "$name" >/dev/null 2>&1; then
    say "$name is already here"
  elif docker pull -q "$name"; then
    say "pulled $name"
  else
    say "could not pull $name, building it from $tag"
    git archive "$tag" | docker build -f "deploy/$1.Dockerfile" -t "$name" \
      --label "org.opencontainers.image.version=$version" \
      --label "org.opencontainers.image.revision=$(git rev-parse "$tag^{commit}")" -
  fi
}

stop_unchanged() {
  say "$*. The running site was not changed." >&2
  exit 1
}

main() {
  version=$1 path=$2 host=$3 project=$4 timeout=$5
  tag=v$version

  cd "$path/deploy" || exit 1
  [ -f .env ] || stop_unchanged "deploy/.env is missing"

  git rev-parse -q --verify "refs/tags/$tag" >/dev/null ||
    git fetch -q origin "refs/tags/$tag:refs/tags/$tag" || stop_unchanged "there is no tag $tag"
  git show "$tag:package.json" | grep -qF "\"version\": \"$version\"" ||
    stop_unchanged "package.json at $tag does not say $version"
  git show "$tag:deploy/docker-compose.yml" | grep -F SEATFINDER_VERSION >/dev/null ||
    stop_unchanged "$tag is older than versioned images and cannot be deployed by this script"

  local before current
  before=$(git symbolic-ref -q --short HEAD || git rev-parse HEAD)
  current=$(running)
  say "running now: ${current:-nothing}"
  record_running "$current"

  (cd .. && get_image api && get_image web) || stop_unchanged "no images for $version"

  # The compose file and schema come from the same tag. Git refuses if a tracked file was edited here.
  git checkout -q --detach "$tag" || stop_unchanged "the checkout could not move to $tag"
  export SEATFINDER_VERSION=$version
  say "applying the schema"

  # --no-recreate and --no-deps keep the database container, and so the cache, out of every deploy.
  local schema_log
  if ! schema_log=$({ compose up -d --no-recreate db && compose run --rm -T --no-deps migrate; } 2>&1); then
    echo "$schema_log" >&2
    git checkout -q "$before"
    stop_unchanged "the schema step failed"
  fi

  pin_version
  say "starting $version, then watching it for $WATCH_SECONDS seconds"
  if ! compose up -d --no-deps --no-build --pull never api refresh web || ! wait_until_healthy; then
    read_reports
    say "$version is not healthy: api=${api:-no answer} web=${web:-no answer} refresh=${refresh:-no answer}" >&2
    inspect_all '  {{index .Config.Labels "com.docker.compose.service"}}: {{.State.Status}}, restarted {{.RestartCount}} times' >&2 || true
    print_rollback
    exit 1
  fi

  [ "$(last_deployed)" = "$version" ] || echo "$version" >>"$HISTORY"
  say "api, web and refresh all report $version"
}

# Without this, the first docker command would read the rest of the script as its input.
main "$@" </dev/null
REMOTE

if [ "$status" -eq 255 ]; then
  echo "deploy: the connection to the server failed. Run the same command again: it picks up where it stopped." >&2
fi
exit "$status"
