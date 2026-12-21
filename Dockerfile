# syntax=docker/dockerfile:1

# Node 26 or newer, always: the @blazetrails/* packages declare
# engines.node >=26, and @blazetrails/rack uses duplicate named capture
# groups (ES2025), which throw a SyntaxError at import time on Node 20 and 22.
# Keep this in step with .node-version and the CI workflow.
ARG NODE_VERSION=26.13.0
FROM node:${NODE_VERSION}-slim AS base

LABEL fly_launch_runtime="Trails"

WORKDIR /app

ENV TRAILS_ENV="production" NODE_ENV="production"

FROM base AS build

RUN apt-get update -qq && apt-get install --no-install-recommends -y build-essential node-gyp pkg-config python-is-python3

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
RUN npm install -g corepack && corepack enable pnpm && pnpm install --frozen-lockfile

# The Rails twin's source shares this build context (.dockerignore) and has
# no place in this image; excluded here, a change under rails/ leaves this
# layer's cache alone.
COPY --exclude=rails . .
# Both boot the app, and sqlite3 refuses to start with no database file. The
# real one is mounted at run time; a scratch file is enough to build against.
RUN SECRET_KEY_BASE_DUMMY=1 TASKS_DATABASE=/tmp/build.db pnpm exec trails-tsc-views build --views app/views
# The image builds dist/ even though nothing runs it yet: the goal is an image
# that runs built JavaScript instead of the .ts source through tsx, and it
# cannot until trails stops hardcoding .ts filenames (trails story
# compiled-app-cannot-boot-without-tsx). Building it here keeps the emit
# working in the exact image that ships, so the switch is a CMD change.
RUN SECRET_KEY_BASE_DUMMY=1 TASKS_DATABASE=/tmp/build.db pnpm run build && rm -f /tmp/build.db

# Assets go under public/, where production serves them; see the script.
RUN ./scripts/build-assets.sh

FROM base

# The tasks checkout is bind-mounted writable, and authoring and ingest commit
# into it from inside this container. Without an identity git refuses with
# "Author identity unknown"; match the identity the host's own tasks commits
# use so the history stays uniform. safe.directory is needed because the
# mounted checkout is owned by the host user, not root.
#
# gh is what StatsSyncJob reads GitHub through, pinned so the JSON it parses
# does not move under it.
ARG GH_VERSION=2.97.0
ARG GH_SHA256_AMD64=a2c9b8497e1f85b1ad0dfcb78b5a622e098801b8e461e459e88e1ee12f018112
ARG GH_SHA256_ARM64=73ea440ecad9c9e284429997ee6f93577bc6f7bc6fba357ef62c53ad8fb641a5
RUN apt-get update -qq && apt-get install --no-install-recommends -y ca-certificates curl git openssh-client \
 && arch="$(dpkg --print-architecture)" \
 && case "$arch" in amd64) sha="$GH_SHA256_AMD64";; arm64) sha="$GH_SHA256_ARM64";; *) exit 1;; esac \
 && curl -fsSL -o /tmp/gh.tar.gz "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${arch}.tar.gz" \
 && echo "$sha  /tmp/gh.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/gh.tar.gz --strip-components=2 -C /usr/local/bin "gh_${GH_VERSION}_linux_${arch}/bin/gh" \
 && rm -rf /tmp/gh.tar.gz /var/lib/apt/lists/*

# Run as uid 1000, the host user that owns the bind-mounted checkout: a commit
# written as root leaves root-owned objects in the tasks repo that the host's
# own agents then cannot rewrite. btwhooks' container does the same.
# The official node image already ships that account as `node`.
# `--chown` on the COPY, not a `RUN chown -R` after it: the RUN rewrote every
# file into a second ~230MB layer, so the image carried /app twice.
COPY --from=build --chown=node:node /app /app
USER node

# The tasks CLI pushes the mounted checkout to git@github.com:blazetrailsdev/tasks.git.
# The key is a deploy key of that repo alone, with write access, mounted
# read-only at /deploy-keys/tasks (docs/deploy.md, "The tasks CLI in
# trailmap"). GitHub's host keys are pinned from https://api.github.com/meta,
# so no first connection is trusted blind.
RUN install -d -m 700 /home/node/.ssh
COPY --chown=node:node --chmod=644 config/github-known-hosts /home/node/.ssh/known_hosts

# Authoring and ingest commit into the mounted tasks checkout from inside this
# container. Without an identity git refuses with "Author identity unknown";
# match the identity the host's own tasks commits use so the history stays
# uniform. safe.directory is needed because git otherwise refuses a repository
# whose ownership it cannot vouch for.
RUN git config --global --add safe.directory '*' \
 && git config --global user.name "Dean Marano" \
 && git config --global user.email "here@dean.is" \
 && git config --global core.sshCommand "ssh -i /deploy-keys/tasks -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes"

# One listener, two audiences, both fronted by dokku's nginx: the public
# hostname behind SSO, and a 127.0.0.1:8080 server block for the JSON API. The
# container publishes NO host port — a fixed one collides with itself on every
# zero-downtime release. Binding 0.0.0.0 is the container's interface, not the
# box's.
ENV PORT=8080
# SIGUSR2 makes any node process in the container print a diagnostic report
# (JS stack, libuv handles, heap) to stdout, even while JS busy-loops (not
# while it is stuck inside a single synchronous native call). docs/deploy.md,
# "Detecting a hang", has the one-liner. --report-exclude-env keeps the
# environment, and every secret dokku injects into it, out of the report:
# the report lands in `dokku logs`.
ENV NODE_OPTIONS="--report-on-signal --report-filename=stdout --report-exclude-env"
EXPOSE 8080
# Keep in step with `web` in the Procfile, which takes precedence over this on
# a dokku deploy. This CMD is what `docker run` uses — CI's boot job, and
# anyone running the image by hand.
CMD ["./bin/trails", "server", "-b", "0.0.0.0", "-p", "8080"]
