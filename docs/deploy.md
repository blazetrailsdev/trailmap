# Deploying trailmap

trailmap runs as a dokku app on the same box as ringo/btwhooks and the agent
fleet. One container, one HTTP listener on `:8080`, two audiences:

| Audience      | Route                                                      | Auth                       |
| ------------- | ---------------------------------------------------------- | -------------------------- |
| The dashboard | `https://trailmap.deanoftech.com`, via dokku's nginx       | SSO (authelia)             |
| The JSON API  | `http://127.0.0.1:8080`, via nginx's loopback server block | none — unreachable off-box |

The API is refused on the public hostname twice over: nginx puts SSO in front
of it, and `_requireLoopback`
(`app/controllers/concerns/loopback-only.ts`) rejects any request carrying
proxy provenance, so a future SSO bypass rule cannot accidentally expose it.

## First-time setup

```sh
dokku apps:create trailmap
dokku domains:set trailmap trailmap.deanoftech.com

# Authoring and ingest commit into the tasks checkout from inside the
# container, so the mount is writable and at the identical host path — the
# database and the repo must look the same from in and out of the container.
# It is the PARENT directory, not `tasks/` alone: one mount serves the tasks
# checkout and `tasks.db` beside it, and `stats-job.db` with its WAL sidecars
# ("The stats database" below has why a sidecar-bearing database needs its
# directory). An app set up before trailmap#71 also carries a tasks-only mount
# nested inside this one; it is redundant, and
#   dokku storage:unmount trailmap \
#     /home/dean/github/blazetrailsdev/tasks:/home/dean/github/blazetrailsdev/tasks
# removes it. `dokku storage:list trailmap` should name only this directory.
dokku storage:mount trailmap \
  /home/dean/github/blazetrailsdev:/home/dean/github/blazetrailsdev

# The JSON API's loopback listener is nginx's, from this repo's
# `nginx.conf.sigil` — there is no dokku port map entry and no docker publish
# to add. (An app created before this fix carries the old
# `-p 127.0.0.1:8080:8080` publish, which is what made it undeployable; remove
# it once with
#   dokku docker-options:remove trailmap deploy "-p 127.0.0.1:8080:8080"
# and confirm with `dokku docker-options:report trailmap`.)

# The RFC's availability decision rests on this: the fleet stops when trailmap
# is down, and the mitigation is that it comes back by itself.
dokku ps:set trailmap restart-policy on-failure:10

# The database and the checkout, at the identical host path the mount uses.
# NOT optional: config/database.ts names it as production's primary, and the
# framework's `active_record.initialize_database` connects at boot, so a
# container without TASKS_DATABASE will not start (it once came up and 500ed
# with `ConnectionNotDefined` on every page that reads a row).
dokku config:set --no-restart trailmap TRAILS_ENV=production NODE_ENV=production \
  TASKS_DATABASE=/home/dean/github/blazetrailsdev/tasks/.git/tasks.db \
  TASKS_DIR=/home/dean/github/blazetrailsdev/tasks

# Also NOT optional. Production reads `secret_key_base` from this variable and
# there is no credentials file to fall back on. Without it the container never
# answers `/up` green, so the health check fails and dokku keeps the previous
# release. Generate it once; changing it later
# invalidates signed cookies.
dokku config:set --no-restart trailmap SECRET_KEY_BASE="$(openssl rand -hex 64)"

# The ingest bearer token. `POST /rfc-refines` (and any later ingest create
# endpoint, through the IngestToken concern) answers 401 to a request whose
# `Authorization: Bearer <t>` is not this value, and refuses EVERY request
# while it is unset: the endpoints fail closed, and boot logs a warning. The
# writer on the box, the tasks repo's `scripts/rfc-refine-done.sh`, reads the
# same value from `~/.config/trailmap/ingest-token`, mode 0600.
TOKEN="$(openssl rand -hex 32)"
dokku config:set --no-restart trailmap TRAILMAP_INGEST_TOKEN="$TOKEN"
install -d -m 0700 ~/.config/trailmap
( umask 077; printf '%s' "$TOKEN" > ~/.config/trailmap/ingest-token )

# The fleet page's data. trailmap relays ringo's event stream and forwards the
# page's controls, so the trailmap CONTAINER has to reach ringo's. They share a
# docker network for that, on which each is addressable by name whatever its
# container IP is this deploy. Without RINGO_BASE the fleet page loads and
# says it has no fleet data; nothing else is affected.
dokku network:create fleet
dokku network:set trailmap attach-post-deploy fleet
dokku network:set btwhooks attach-post-deploy fleet   # then restart btwhooks once
dokku config:set --no-restart trailmap RINGO_BASE=http://btwhooks.web:8080
dokku sso:protect trailmap

# THE HUB DATABASE. The owner/repository hierarchy (`/:owner`,
# `/:owner/:repo` and its eight tabs) lives in Postgres, not in the tasks
# SQLite file — see `config/database.ts` and `app/models/hub.ts`. A dokku
# postgres service, linked under an ALIAS: trailmap has no primary Postgres,
# so the stock `DATABASE_URL` name would read as if it did.
#
# Linking restarts the app, so do it when a restart is acceptable (or add
# `--no-restart` and deploy afterwards).
dokku postgres:create trailmap-hub
dokku postgres:link trailmap-hub trailmap --alias HUB_DATABASE   # → HUB_DATABASE_URL

# Then the schema and the seed rows, IN THE APP CONTAINER — see "Migrating the
# hub" below for why it cannot be run from a host checkout. NO `--database hub`.
# After this first time, deploys migrate the hub themselves (Procfile release).
dokku run trailmap bin/trails db:migrate
dokku run trailmap bin/trails db:seed
```

`HUB_DATABASE_URL` is as NOT optional as `TASKS_DATABASE`:
`config/initializers/hub-database.ts` refuses to boot without it, for the
reason that initializer records — a container that comes up without a
connection answers `/up` green and 500s on the first page that reads a row.

## The hub database

|         |                                                                      |
| ------- | -------------------------------------------------------------------- |
| Service | `dokku postgres:create trailmap-hub`, linked as `HUB_DATABASE`       |
| Schema  | `db/hub-migrate/*`, dumped to `db/hub_schema.ts`                     |
| Tables  | `owners`, `repositories`, `repository_settings`, `settings`, `users` |
| Backups | `dokku postgres:export trailmap-hub > hub.dump`                      |

**Back it up.** Everything in the tasks database is reconstructible from the
content tree in git (`tasks ingest`); nothing in the hub is. The repository
rows can be re-seeded from `FLEET_REPO_PATHS`
(`Repository.importFleetRepos`), but the feature switches and the
application settings someone turned off by hand exist only here.

A second service for development is the same two commands with a different
name (`trailmap-hub-dev`), and `scripts/dev-hub-url.sh` prints a URL a
process on the box can reach it by without exposing a port.

**Nothing deploys against the dev hub, so nothing migrates it.** After pulling
a change that adds a `db/hub-migrate` file, and before booting, run:

```sh
HUB_DATABASE_URL="$(scripts/dev-hub-url.sh)" pnpm db:migrate
```

A boot against an unmigrated dev hub refuses with "names a database without
the hub schema (no <table>)", and that command is the fix.

### Migrating the hub

**Deploys do this.** The `Procfile` declares a `release` task that runs
`db:migrate` in a container built from the new image, before it serves
traffic, so a release that adds a hub table migrates on the way in. A failed
release task fails the deploy and leaves the running containers alone, so a
hub that cannot be migrated never gets a container serving pages against it.

That failure is silent on its own: `/up` stays green on the old containers and
`dokku logs:failed` finds nothing (trailmap#180). So the task is `bin/release`,
which runs `bin/trails db:prepare` and, when it fails, mails its last 40 lines
to `EMAIL` over `SMTP_ADDRESS` with curl (not through the app, whose boot may
be what failed), then exits with the task's status so dokku still refuses the
deploy.

Two things about that mail are not obvious, and both were found by failing a
real release (below), not by reading the script:

- **The release container is on `attach-post-create` networks only.**
  `attach-post-deploy` joins the web and worker containers after a deploy and
  never the release task's. When `SMTP_ADDRESS` is a docker network alias, as
  `dokku.mail.default` is, the mailers resolve it and `bin/release` gets
  `curl: (6) Could not resolve host`. The relay's network therefore belongs in
  `attach-post-create`, which every container of the app joins, the release
  task's included:

  ```sh
  dokku network:set trailmap attach-post-create dokku.mail.default
  dokku network:set trailmap attach-post-deploy fleet
  ```

  It takes effect at the next deploy. A web container deployed that way came
  up on `bridge` and `dokku.mail.default`, so the mailers keep their route.

- **STARTTLS is required only when credentials are sent.** With
  `SMTP_USER_NAME` set, `bin/release` passes curl `--ssl-reqd` and a relay
  without STARTTLS gets no mail and no password. With none it passes `--ssl`,
  STARTTLS when offered, as the mailers' `enableStarttlsAuto` does:
  `dokku.mail.default` is a postfix on a private docker network that takes no
  login and offers no STARTTLS.

### The release-alert drill

`scripts/smoke-release-alert.sh` proves `bin/release` against a local sink in
CI. `scripts/drill-release-alert.sh` proves the rest on the box: one real
release, refused by dokku, on a preview app.

```sh
scripts/preview.sh up <pr> <sha>            # the preview, serving <sha>
scripts/drill-release-alert.sh <pr> <sha>
scripts/preview.sh down <pr>
```

It lends the preview production's `EMAIL` and `SMTP_*` and production's
`attach-post-create` networks, pushes `<sha>` plus one hub migration that
throws, and takes all of it back on exit. It passes when dokku refused the
push because of that migration, `bin/release` reported no mail it could not
send, and `<app>.web.1` has the container id it had before and still answers
`/up`. The mail itself is read in `EMAIL`'s inbox, and in the relay's log
(`docker logs dokku.mail.default`, `status=sent`). `DRILL_NETWORKS=<network>`
overrides the networks, to try a setting on the preview before making it on
production.

The push goes straight to dokku. `preview.sh up` with a changed
`db/hub-migrate` stops the old container and re-copies the hub first, which is
right for a preview and is not what a production deploy does.

`release` rather than `app.json`'s `scripts.dokku.predeploy`, which also
works: a predeploy container is COMMITTED back into the built image — that is
what it is for — and `db:migrate` rewrites `db/schema.ts` and
`db/hub_schema.ts` as it runs, so every release would bake a schema dump into
the image. A release container's changes are discarded, which is why dokku's
deployment-tasks page names it for migrations.

To run it by hand — the first deploy, or a repair:

```sh
dokku run trailmap bin/trails db:migrate   # both databases
```

**Not `pnpm db:migrate`, and not from a host checkout.** Both halves of the
obvious recipe are wrong here, and each fails differently:

- **`pnpm` is not in the runtime image.** The Dockerfile enables it with
  `corepack enable pnpm` in the BUILD stage only, and corepack's shims live
  outside `/app`, which is all the final stage copies. `dokku run trailmap
pnpm db:migrate` therefore hands `pnpm` to the image's `node` entrypoint as
  a script path and dies with `Cannot find module '/app/pnpm'`. Call the
  binary the way `CMD` does instead.
- **The hub's hostname does not resolve on the host.** `dokku postgres:info
trailmap-hub --dsn` prints `@dokku-postgres-trailmap-hub:5432`, a name that
  exists only on the docker network the service and the app share. A host
  checkout with that URL in its environment cannot connect at all. (For local
  work against the dev service, `dokku postgres:info <service> --internal-ip`
  gives an address the host can reach.)

Seeds are NOT part of the release task: they are first-time setup, and
`db/seeds.ts` is idempotent, so running it again is harmless.

It used to print its output TWICE, because `trails db:seed` loaded the file
once per configured database. trails#8768 fixed that — Rails loads
`db/seeds.rb` once, through the seed loader — so one run is now one load. The
`db:reset` and `db:setup` paths always seeded once, since both narrow to
`--database primary` before fanning out.

**Never `pnpm exec trails db:migrate --database hub`.** That flag narrows the
registered database configurations to the one targeted, and
`DatabaseConfigurations#isPrimary` answers "the first registered config" for
any name that is not literally `primary` — so the hub becomes primary for every
schema question inside the command, and a FRESH hub database gets `db/schema.ts`
— the task domain's SQLite schema — loaded into it. Observed: `stories`,
`rfcs`, `events` and the join tables created in Postgres, with
`schema_migrations` holding only the dump's version.

It is a trails defect, tracked upstream, and it is also why nothing in this
repository passes `--database`: the unflagged command registers both
configurations and is correct, and it is what a Rails user would run anyway.

`app.json` declares the startup healthcheck dokku polls after a deploy
(`GET /up`, 12 attempts, 5s apart); the `Procfile` declares the release task
above and the `web` process.

`web` is in the Procfile even though the Dockerfile's `CMD` says the same
thing. A Procfile takes precedence over `CMD` for the process types it names,
and dokku's process docs warn that an app whose Procfile declares no `web` has
"the process count for every process type set to zero" under
`ps:scale --clear`. The duplication is one line and removes the question;
the two have to be kept in step, and both say so.

The healthcheck alone cannot catch an unmigrated hub — `/up` reads no row, so
a container with `HUB_DATABASE_URL` set and no tables answers it green and
then 500s with `relation "repositories" does not exist` on `/dashboard` and
every page under `/:owner`. That is what the release task is for; it is the
reason this is a deploy step and not a runbook entry.

## Who the viewer is

The viewer is an `Owner`, found by the person's Authelia username
(`app/controllers/concerns/viewer.ts`):

- **With sign-in set up** ("Signing in" below), it is whoever is signed in to
  trailmap through Devise. `Remote-User` alone makes nobody a viewer.
- **Without it**, it is `Remote-User`, which Authelia's proxy sets on every
  request `sso:protect` lets through. PR previews and the Rails app run this way.

That is what a `private` repository is enforced against: its tabs 404, and its
row is left off the owner page, for anyone who is not its owner or a
`repository_collaborators` row.

So before a repository is made private, the person who should still see it
needs an `owners` row whose `login` is their Authelia username, and — unless
that row owns the repository — a collaborator row. Loopback carries no
`Remote-User` and is anonymous: the CLI, ringo and the smoke suite see public
repositories only. With SSO off and no sign-in, so is everyone.

## Signing in

Devise signs people in through Authelia's OpenID Connect provider
(`config/initializers/devise.ts`). There is no password in trailmap: a `users`
row is Authelia's subject and username, written on the first sign-in.
`sso:protect` stays on in front of it, so the site is as closed as before.

It is off until all four `OIDC_*` settings are present. To turn it on:

```sh
SECRET="$(openssl rand -hex 32)"
CALLBACK=https://trailmap.deanoftech.com/users/auth/authelia/callback

# The client, on the Authelia frontend service, which is named `production`.
dokku sso:oidc:add-client production trailmap "$SECRET" "$CALLBACK"
dokku sso:frontend:apply production

# OIDC_ISSUER must equal the `issuer` in Authelia's
# /.well-known/openid-configuration exactly: no trailing slash.
dokku config:set trailmap OIDC_ISSUER=https://auth.deanoftech.com \
  OIDC_CLIENT_ID=trailmap OIDC_CLIENT_SECRET="$SECRET" OIDC_REDIRECT_URI="$CALLBACK"
```

**From then on, everyone has to press "Sign in" once to see private
repositories**, whatever Authelia already knows about them. Unsetting any of the
four goes back to `Remote-User`.

The session is trailmap's own cookie, so it can outlast the Authelia one.
"Sign out" ends trailmap's session and leaves Authelia's. A request that Authelia
lets through as someone else ends the session it finds. `/log` names the actor
from `Remote-User` either way.

## The stats database

`/graphs/parity` charts the trails port's convergence out of the stats database
`StatsSyncJob` fills (`stats-job.db`; ringo's `/crons` fills `stats.db`, which ringo
still reads). trailmap only ever READS
it: `statsEntry()` in `config/database.ts` opens it `readonly: true`,
which SQLite enforces at the driver.

**`STATS_DB` is OPTIONAL**, and that is the one way it differs from
`TASKS_DATABASE` and `HUB_DATABASE_URL`. Those two back every page, so
`config/initializers/*.ts` refuse to boot without them. This one backs a single
page, on a multi-gigabyte host file most deployments do not have, so
nothing opens the connection (`hasStatsDatabase()`) and the page says the
source is missing. Every other page is unaffected. A deployment with no
stats database is supported, not broken.

To serve the page, its directory must be in the container, and named:

```sh
# The DIRECTORY, not the file, and writable. SQLite finds `stats-job.db-wal` and
# `stats-job.db-shm` by path, beside the database, and a READ-ONLY connection to a
# WAL database still maps the `-shm` — so the directory it lives in has to be
# writable even though trailmap never writes the database itself.
#
# Mounting the file alone does not work (the sidecars are not in the mount, and
# the mount breaks if the writer ever replaces the inode), and neither does
# linking it into a tidier directory: a symlink is resolved inside the
# CONTAINER's mount namespace, where the target path does not exist, and a hard
# link gives readers their own `-shm` while the writer uses the original, which
# is two shm files for one WAL database.
#
# It is the parent-directory mount from "First-time setup" — already in place
# there, so there is nothing more to mount; this is all the stats database adds.
dokku config:set --no-restart trailmap \
  STATS_DB=/home/dean/github/blazetrailsdev/stats-job.db
```

**`STATS_DB` reads `stats-job.db`, the stats-sync job's file, not the crontab's
`stats.db`.** The packages pages read `package_meta`, `package_file_stats`,
`package_tag_*`, `package_mark_stats` and `package_skip_tests`, and only the job
writes those; `stats.db` has none of them, so pointing at it renders "No
package data". Before the switch (2026-11-06) `stats-job.db` held every table
and column `stats.db` has, at the same row counts and latest `pr_number`, except
the PRs opened between the job's 03:00 run and the crontab's: the job's file can
trail by up to a day, never by a table. `/graphs/parity` loses nothing to that
lag: `ParityRefresh` joins the compare tables to `pull_requests` on
`merge_commit_sha`, and the job writes a PR's compare rows in the same run as
its `pull_requests` row, so the newest day is missing whole, never half-joined.
The job writing the file while the web container reads it is ordinary WAL
concurrency: one writer, readers on snapshots, both sharing the `-shm` in the
mounted directory. Re-run that comparison before pointing
`STATS_DB` anywhere else:

```sh
cd /home/dean/github/blazetrailsdev
for t in $(sqlite3 -readonly stats.db "SELECT name FROM sqlite_master WHERE type = 'table'"); do
  echo "$t $(sqlite3 -readonly stats.db "SELECT count(*) FROM \"$t\"") $(sqlite3 -readonly stats-job.db "SELECT count(*) FROM \"$t\"")"
done
```

A narrower alternative, if mounting the whole directory is unwanted: move
`stats-job.db` and its two sidecars into a directory of their own with the
worker stopped, mount only that, and point `STATS_DB` and `STATS_SYNC_DB` at it.
The job writes the file from inside the container, so the mount must stay
writable.

`scripts/smoke-prod.sh` tier 2 asserts the endpoint is actually serving —
`tier2.graphs-parity-data` requires the payload to name at least one run and one
package, because the no-stats answer is `{"error": …}`, which satisfies a looser
"is an object" check and let the page be dark in production unnoticed.

## The trails checkout

`/packages/:name` shows the package's `packages/<pkg>/parity.config.ts`, read
from a local trails checkout (`lib/package-parity-config.ts`). `TRAILS_DIR`
names it (a package of another repository links its file on GitHub instead).
Unset, it is `trails/` beside the tasks checkout, which is
`/home/dean/github/blazetrailsdev/trails` on the box, inside the parent-directory
mount from "First-time setup". So production needs no new mount and no variable.

What this accepts, on purpose (trailmap#263):

- **The web process runs that file.** The config is TypeScript and only usable
  by importing it. Every package config imports only types, so nothing else
  from trails loads. But a GET imports whatever the checkout's working tree
  holds, on any branch, uncommitted edits included, inside the process that
  holds trailmap's secrets and database handles. The checkout is the
  operator's own and is kept on `main`. Do not point `TRAILS_DIR` at a
  checkout anyone else can write.
- **It is the working tree, not the synced commit.** The page header's
  "as of #N" names the stats sync's commit. The config card names the file's
  local path and says it may be ahead of that commit.
- **A file that does not import shows an error on the page.** For example, a
  checkout mid-merge, or a config with no `units`. The page still renders.

The Rails twin has no Node and does not read the file (`rails/DEVIATIONS.md`).

## Error reporting

Errors go to Bugsink (`https://bugsink.deanoftech.com`, behind SSO), which
speaks the Sentry protocol. `config/initializers/error-reporting.ts` turns it
on when `SENTRY_DSN` is set, and does nothing when it is not (development,
tests, preview apps).

```sh
dokku config:set trailmap SENTRY_DSN=http://<key>@bugsink.web:8000/<project-id>
```

The Rails twin reports the same way, through `sentry-rails`
(`rails/config/initializers/sentry.rb`), to its own Bugsink project
`trailmap-rails` in team `fleet`:

```sh
dokku network:set trailmap-rails attach-post-deploy fleet
dokku config:set trailmap-rails SENTRY_DSN=http://<key>@bugsink.web:8000/<project-id>
```

The DSN comes from the `trailmap` project in Bugsink, with its host rewritten
from the public URL to `bugsink.web:8000`: the app posts over the dokku
`fleet` network, because SSO would turn the public URL's ingest away. Bugsink
must be attached to `fleet` (`dokku network:set bugsink attach-post-deploy
fleet`) and allow that host name (`ALLOWED_HOSTS` includes `bugsink.web`).

**Nobody is alerted until a recipient is set up.** As of 2026-12-27 the
`trailmap` project has none, so an event is seen only by opening Bugsink. Add
a messaging service (Slack, Discord, Telegram and others) on the project's
alerts page, `https://bugsink.deanoftech.com/projects/<project-id>/alerts/`.
Email alerts need a project member and an `EMAIL_HOST` on the `bugsink` app
instead. An alert goes out when an issue is new, regresses or is unmuted;
repeats are grouped into the issue and send none.

## Web push

`/push-test` subscribes the visiting browser to web push and sends it a
notification, through `@blazetrails/web-push` (the Rails twin: the `web-push`
gem). The server signs each push with a VAPID key pair, and a browser's
subscription is bound to the public key it subscribed with, so the pair is set
once and kept:

```sh
dokku config:set trailmap $(scripts/vapid-keys.sh) VAPID_SUBJECT=mailto:<an address that reaches an operator>
```

`scripts/vapid-keys.sh` prints `VAPID_PUBLIC_KEY=` and `VAPID_PRIVATE_KEY=`
from `openssl` alone. `VAPID_SUBJECT` is who a push service contacts about
this sender (a `mailto:` or `https:` URL); unset, the app signs as its own
origin. Without the two keys the page says so and its buttons stay off.
`trailmap-rails` takes the same three settings, and a pair of its own: it is a
different origin, so no browser subscription is shared between the two.

`/releases` uses the same pair for "Notify me", which needs all three settings:
the pushes are sent by the `worker` process, which has no request to take an
origin from. Pressing it stores the browser's subscription in the hub
(`push_subscriptions`).

The events come from ringo's release watch loop (btwhooks `webhook/releases.go`),
in the `btwhooks.web` container. It posts to `http://trailmap.web:8080` over the
`fleet` network with `Host: 127.0.0.1`, as all of ringo's API calls do
(`webhook/trailmap.go`): the API answers 404 to the `trailmap.web` host name.
The same request by hand, from the box:

```sh
curl -X POST http://127.0.0.1:<port>/releases/events -H 'Content-Type: application/json' \
  -d '{"kind":"npm-auth","version":"0.1.0-alpha0.13","url":"https://www.npmjs.com/auth/cli/..."}'
```

`kind` is `npm-auth` or `ready-to-merge`. The answer is 202 `{"queued":N}`, one
`ReleasePushJob` per subscription, and tapping the notification opens `url`.
Like the rest of the API it answers loopback only, with a 404 to anything that
came through nginx or carries an `Origin`. A subscription the push service says
is gone is deleted.

A browser has one push subscription per origin, so `/push-test` and `/releases`
share it: unsubscribing on `/push-test` also ends release notifications, and the
stored row goes when the next push to it is refused.

`/push-test` itself stores nothing. Its subscription stays in the browser, and each "Send"
posts it back to `POST /push-test`, which pushes to it synchronously and
answers with what the push service said. The endpoint in that POST comes from
the browser, so the app refuses any host that is not one of the push services
in `config/web-push.ts` (`PUSH_HOSTS`) before it connects: FCM, Mozilla, Apple
and Windows. The app's container needs outbound HTTPS to those hosts.

`public/service-worker.js` is the worker the page registers. It shows pushed
notifications and handles no `fetch`, so it never serves a page.

## Deploying

```sh
git remote add dokku dokku@localhost:trailmap   # once
./scripts/deploy.sh
```

### From the CI-built image (the default)

```sh
./scripts/deploy.sh --from-image
```

CI's `image` job builds the Dockerfile, boots the result with
`scripts/smoke-image.sh`, and on `main` pushes it to
`ghcr.io/blazetrailsdev/trailmap:<sha>` with the workflow's `GITHUB_TOKEN`
(`packages: write`). `--from-image` pulls the tag for `origin/main` and runs
`dokku git:from-image trailmap <image>`, so the box runs no build and ships
exactly the bytes CI tested. The `release` task (`db:prepare`, Procfile) and
the healthchecks run as before. The box needs a pull credential once, because
the package is private:

```sh
# a classic PAT with read:packages only
echo "$TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
```

`git push dokku` still works (`./scripts/deploy.sh` without the flag), and is
the fallback when ghcr is unreachable or CI has not pushed the commit yet. It
force-pushes (`+<sha>:trunk`): `git:from-image` leaves a synthetic commit on
dokku's `trunk`, so a plain `git push dokku main:trunk` after one is refused as
a non-fast-forward. Both modes deploy `origin/main`'s commit, not the local
branch, and `--from-image` sets `GIT_REV` to that commit before the release,
since `git:from-image` would otherwise record its synthetic one. A redeploy of
the commit already running runs `dokku ps:rebuild` instead, because both a push
and `git:from-image` would be no-ops. In `--from-image` mode "already running"
means `GIT_REV` is the sha AND the running container's image carries every
layer of `<image>:<sha>` (git:from-image's `FROM <image>` wrapper keeps them as
a prefix). A manual `git push dokku`, `ps:rebuild` of a git build, or a rollback
leaves a container built on the box, whose layers are its own, so the next
`--from-image` runs the full `git:from-image` with nothing to clear by hand;
in push mode it is `GIT_REV`, which dokku sets from the pushed commit.

Either way the script then redeploys the Rails twin at the same commit
(`git push dokku-rails +<origin/main sha>:trunk`, docs/deploy-rails.md) and fails if `trailmap-rails.web.1` was not
replaced, so the twin cannot fall behind unnoticed. `--no-rails` skips it.

The app deploys while it is running — no `ps:stop`, no downtime. nginx holds
`127.0.0.1:8080`, not the container, so dokku's zero-downtime release (new
container up, then old one down) has nothing to collide over; nginx re-points
at the new container's IP on reload.

**Use the script rather than a bare `git push dokku main:trunk`.** The push
exits non-zero even on a successful deploy — the uptime-monitor plugin runs
last and cannot reach Uptime Kuma on this box — so its exit status says
nothing, and a failed RELEASE after a successful BUILD leaves the old container
serving with no other outward sign. `scripts/deploy.sh` reads the running
container's id before and after and fails loudly when it did not change.

**`GIT_REV` does not tell you what is running.** dokku sets it during the
build, so `dokku config:get trailmap GIT_REV` reports the commit you pushed
whether or not the release replaced anything.

**The CONTAINER id is the witness, not the image id.** A redeploy of an
unchanged commit builds a byte-identical image, so an image-id comparison calls
a perfectly good release a failure. That is not hypothetical: the first real
redeploy this script was written for printed `DEPLOY FAILED` seconds after
dokku had renamed the new container into place. Replacing the container is the
property being checked, and only the container id changes every time that
happens:

```sh
docker inspect trailmap.web.1 --format '{{.Id}}'     # changes on every release
docker inspect trailmap.web.1 --format '{{.Image}}'  # changes only on a new build
```

A new image behind an unreplaced container is the original port-collision
failure, so the script prints both and says when the image is unchanged.

**The stale-image check is against the tag, not against the previous read.**
For eleven merged PRs the box served the first deploy's image while every later
build was tagged `dokku/trailmap:latest` and thrown away. A before/after
comparison cannot see that state — both reads return the same stale image and
agree — so what the script asserts is that the running container's image _is_
the one the tag points at:

```sh
docker inspect trailmap.web.1 --format '{{.Image}}'
docker inspect dokku/trailmap:latest --format '{{.Id}}'   # must be equal
```

That holds on every deploy rather than only across the one transition off the
PR #1 image, and it is the property that transition was evidence of.

### A task-domain migration: tasks repo first

`tasks.db` is migrated by the tasks CLI, never by a trailmap deploy. A change
that adds a file under `db/migrate` lands in this order:

1. Merge the same migration in the tasks repo, and run it there (`pnpm tasks`
   migrates `tasks.db`).
2. Merge and deploy the trailmap release that reads it.

Between the two, `/up/ready` stays 200: a database AHEAD of the release is
ready, and the `migrations` check carries a `warning` naming both versions,
which `scripts/smoke-prod.sh --tier 1` prints. The reverse order is the
defect: a database BEHIND the release (or with no version) is 503.

### After every deploy

`scripts/deploy.sh` gates on `scripts/smoke-prod.sh --tier 0 --tier 1` and fails
on any assertion in either. The suite is the same one that runs between
deploys, so the deploy gate and the schedule cannot drift apart:

```sh
./scripts/smoke-prod.sh --tier 0   # /up on loopback
./scripts/smoke-prod.sh --tier 1   # /up/ready, both migration heads, the loopback API, the public vhost
./scripts/smoke-prod.sh --tier 2   # every read verb and page, by shape, and the tasks CLI
```

### Between deploys

Tiers 0 to 2 run from the host crontab, every 30 seconds, every minute and
every 5 minutes. `scripts/smoke-cron.sh <tier>` is what cron runs: it takes a
per-tier lock, so a slow tier is skipped rather than stacked; tells the suite
its deadline (`TRAILMAP_SMOKE_DEADLINE`, five seconds before the kill), so a
hung verb costs one allowance and everything it left no time for fails by name;
kills a tier ten seconds short of its cadence if it runs on anyway; and appends
each run to
`~/github/blazetrailsdev/smoke-tier<N>.log`, which ringo reads into three rows
on `/crons`. A red row there is the report. Cron's own is mail nobody reads.

```sh
./scripts/start-worktree.sh smoke-canary   # once: the worktree tier 2 runs the CLI from
./scripts/smoke-cron.sh --crontab          # the four entries; add them with `crontab -e`
```

Install them from the main checkout, so the entries name a path that outlives
any worktree. Tier 2's half of this is the `tasks` binary, run from
`smoke-canary` by the login shell, because what breaks for an agent is `PATH`,
the installed link and `TRAILMAP_URL` rather than the endpoint. Each has its own
assertion (`tier2.cli-binary`, `tier2.cli-worktree`, `tier2.cli-trailmap-url`),
and a verb one of them stopped says which. The crontab entry sets
`TRAILMAP_URL` until agents get it from their shell (RFC 0136 phase G); delete
it from the entry then, so the canary reads the value an agent reads.

The schedule moves into trailmap with its own scheduler (story
`move-the-smoke-schedule-into-trailmap`).

Each assertion prints `PASS` or `FAIL`, a stable name
(`tier1.public-vhost-redirects`) and a detail, tab-separated; the name is the
key and is never renamed. `tier1.migration-head` is `/up/ready`'s `migrations`
check: it compares the `schema_migrations` head against the last version under
`db/migrate` in the running image and names both when they differ.
`tier1.hub-migration-head` is the same for the hub: `/up/ready`'s
`hub_migrations` check, Postgres's `schema_migrations` against
`db/hub-migrate`. Without `HUB_DATABASE_URL` the check answers `skipped` (green)
rather than raising — only a test process can serve without one, since the hub
initializer refuses to boot — and the smoke assertion fails a `skipped` answer,
so production can never pass it that way.

`/up/ready`'s `database` check also goes red when the file at `TASKS_DATABASE`
is no longer the file the connection opened (a restore or `cutover-import.sh`
put another one there): the boot records the path's `dev`/`ino`, and each probe
compares. Where no identity could be recorded it falls back to existence and
says so in `identity`.

**A database that is AHEAD fails the deploy too, and that is intended.** The
tasks CLI migrates the same `tasks.db`, so the head can move without a trailmap
release. The release just deployed is then reading columns it was not written
for, which is the failure the check exists to catch, and a deploy that reports
success over it would be the silent case again. The message says which side is
behind ("the database is ahead of this release"); the fix is to deploy a
trailmap that carries the migration, not to re-run the deploy.

Tiers 1 and 2 need `jq` on the box. A host without it fails
`tier1.jq-installed` by name rather than a probe assertion.

By hand:

```sh
# SSO protection has come off a redeploy on sibling apps. Verify, and re-apply
# if the public hostname answers 200 instead of redirecting to auth.
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' \
  -H 'Host: trailmap.deanoftech.com' http://127.0.0.1/
# expected: 302 https://auth.deanoftech.com/?rd=https://trailmap.deanoftech.com/
dokku sso:protect trailmap   # only if it answered 200

curl -s http://127.0.0.1:8080/up             # expected: 200 (the framework's green page)
curl -s http://127.0.0.1:8080/stories/ready  # a guarded endpoint, see below

# Readiness: 200 with every check named, or 503 with `failing` naming the red
# ones — the database opens, it holds stories, the tasks checkout is writable
# and git has an identity there. Loopback-only, like the rest of the API.
curl -s http://127.0.0.1:8080/up/ready | jq
# The domain itself: a real ready queue, its row count and latency. Expensive
# by design — for the canary, never for a supervisor. While it ranks, every
# other request (`/up/ready` included) waits about its `latency_ms`; they are
# delayed, not failed, so give a `/up/ready` poller a timeout above one `deep`.
# Overlapping calls share one ranking, and past 5s it answers 503 — see below.
curl -s http://127.0.0.1:8080/up/deep | jq
```

### What bounds `/up/deep`

Measured on 2026-10-12 against the live database (12,682 stories, 144 in the
queue): one ranking takes 0.7s warm and 1.1–1.3s cold, of which about 0.53s is
one query, loading every story as a record, and 0.1s is the other five. A
timer started beside it did not fire once: SQLite is synchronous here, so the
ranking's `await`s never return to the event loop.

- **One ranking at a time.** A `deep` that arrives while one is in flight
  awaits that run and answers with its result. Eight overlapping canaries used
  to hold `/up/ready` for 8.4s; they now cost one ranking.
- **A 5s bound** (`ProbesController.deepTimeoutMs`): about four times the
  slowest ranking measured, and SQLite's busy timeout, so a locked database
  and a slow ranking are red at the same moment. Past it `deep` answers 503
  with `"error": "timeout: the ready queue took longer than 5000ms"`.
- **What the bound cannot do** is interrupt the ranking. Nothing in the
  process runs while it does, the timer included, so a ranking that takes 8s
  is answered at 8s — red, and naming the timeout, but late. A caller that
  must not wait sets its own `curl -m`.

The ranking does NOT yield between its six queries, and that was decided
rather than left: three quarters of the time is the single story load, so
yielding between queries would still stall everything for half a second at a
stretch. The cheaper ranking is the one `/backlog` already uses, from plucked columns
(`Story.rankingOutline`, 0.1s for the same six queries).

`deep`, `GET /stories/ready` and `next-bundle` now rank over plucked columns
(`Story.readyQueue` and `Story.bundle`, which add `est_loc` and `cluster` to
the outline for the packing) and load records only for the rows they answer
with. Measured on 2026-10-21 against a snapshot of the live database (13,698
stories, 275 in the queue), warm, with the same rows answered:

| path                                          | stall      |
| --------------------------------------------- | ---------- |
| `rankingIndex` (every story a record), before | 0.73–0.94s |
| `readyQueue`, after                           | 0.14–0.15s |
| `bundle --max-loc 250`, after                 | 0.12–0.14s |

`pnpm gate` is byte-identical over the same snapshot.

`GET /stories/ready` and `next-bundle` now start from rows kept until `tasks.db`
changes (`app/models/snapshot.ts`). `deep` does not: it reads every table again
on each call (`Story.readyQueue({ fresh: true })`), so a table that cannot be
read turns it red. Measured on 2026-12-28 on a copy of the live database (20,798
stories) with the box at a load of 85, that is 0.8–1.4s, inside the 5s bound.

`/up` is UNGUARDED, so a 200 from it proves only that the listener is up. The
thing that has broken twice is `_requireLoopback` refusing a request that
arrived carrying proxy provenance, and only a guarded endpoint can show that —
which is why the script asks for `/stories/ready` by name and fails on a 404
from it.

**The release's database.** `/stories/ready` must answer 200, and the script
fails otherwise. A 500 there is `ConnectionNotDefined` or a missing file: the
release lost its mount or its `TASKS_DATABASE`. The configuration that closed
`mount-the-tasks-database-into-the-release`, as the box reports it:

```sh
dokku storage:report trailmap
#   host path:      /home/dean/github/blazetrailsdev/tasks
#   container path: /home/dean/github/blazetrailsdev/tasks
#   readonly:       false
dokku config:show trailmap
#   TASKS_DATABASE: /home/dean/github/blazetrailsdev/tasks/.git/tasks.db
#   TASKS_DIR:      /home/dean/github/blazetrailsdev/tasks
```

The container runs as uid/gid 1000, the host owner of `tasks.db`, so the bind
mount is writable with no permission work. `TASKS_DIR` is needed as well as
`TASKS_DATABASE`: the show pages read each document's markdown off disk.

`/deploys/log` reads each run's log from ringo's pane-log directory (`<data dir>/sessions/panes`), read-only,
so a log reads with ringo down. The capture is the `pipe-pane` file ringo's
`DeployRun.LogFile` names; trailmap reads its base name, raw or as the `.gz`
ringo's sweep leaves, so every run already finished is readable as it stands —
there is nothing to backfill. Mount it and name it:

```sh
dokku storage:mount trailmap /home/dean/.btwhooks/data/sessions/panes:/deploy-logs:ro
dokku config:set trailmap DEPLOY_LOGS_DIR=/deploy-logs
```

Unset, the log is relayed from ringo as before. The run HISTORY is still
ringo's until `move-deploys-and-sweeps-into-the-database`; the row is what
names the file.

**Decided: the mount is read-write.** Authoring and ingest commit into the
checkout from inside the container, and the mutation endpoints exist to write.
The CLI still opens the same file, so the guard against two writers is
sequencing (below), accepted until `move-the-tasks-cli-into-trailmap` makes
trailmap the only writer of the task tables. Both writers use WAL and a shared
busy timeout — see [write-protocol.md](write-protocol.md).

A 404 from the loopback API — rather than a connection refused — means the
request reached the app with `X-Forwarded-*` headers on it and `_requireLoopback`
refused it. nginx's loopback server block must set none: read the block in
`nginx.conf.sigil`, whose guard (`scripts/check-nginx-sigil.sh`) fails CI on a
reintroduced forwarding header.

## trailmap as the sole writer

The mutation endpoints (`POST /stories/claim` and its eight siblings) make
trailmap ABLE to write: `config/database.ts` no longer asks for a read-only
connection, and `pool: 1` serializes the verbs in-process so concurrent
requests cannot race into `SQLITE_BUSY`.

It is not yet the ONLY writer. The `tasks` CLI still opens the file directly;
it becomes an HTTP client in `move-the-tasks-cli-into-trailmap`, which deps on
this story precisely because the endpoints have to exist first. Until that
lands the two writers do not actually overlap — nothing posts to these
endpoints yet — but the guarantee is a sequencing promise, not a property of
this change, and treating it as already true is how you end up with two live
writers on a WAL database.

The RFC accepts what that costs: with the CLI behind the API, trailmap being
down stops the fleet. The mitigation is the restart policy and the healthcheck
above, NOT a second write path — a fallback that opened the file directly would
resurrect the second read model this RFC exists to delete.

```sh
# The write path, end to end. `record-spawn` is the safe probe: it appends an
# `events` row and moves no story state.
curl -sS -X POST http://127.0.0.1:8080/stories/record-spawn \
  -H 'Content-Type: application/json' \
  -d '{"rfc":"0136-trailmap","source":"deploy-probe"}'
# expected: {"ok":true,"lines":["recorded spawn (deploy-probe) for rfc 0136-trailmap"]}
```

## The tasks CLI in trailmap: `TRAILMAP_TASKS_SYNC`

RFC 0393 moves three things ringo does into trailmap. Each runs the tasks
CLI (`$TASKS_DIR/bin/tasks`) against the mounted checkout:

- `TasksSyncJob` runs `ingest` then `export` at the top of each hour
  (`config/recurring.yml`). A failed run is a Bugsink event in the `trailmap`
  project (see "Error reporting"), not mail to `EMAIL`. That section also
  says how to be alerted of one: today nobody is.
- `POST /tasks-sync` queues an `ingest`. Requests that arrive while one is
  queued collapse into it.
- `POST /stories` runs `new`.

All three are off until `TRAILMAP_TASKS_SYNC=1`. Setting it is the handoff
switch. With it on, the boot fails unless:

- the checkout has `bin/tasks` and `node_modules/.bin/{esbuild,tsx,markdownlint-cli2,lint-staged}`
  (run `pnpm install` in the checkout on the host);
- `git push --dry-run origin HEAD:refs/heads/trailmap-push-probe` succeeds
  from inside the container. It reaches receive-pack, so a read-only key
  fails it, and it writes nothing. `new`, `ingest`
  and `export` all push, and the CLI exits 0 on a failed push.

**The push credential** is a deploy key of `blazetrailsdev/tasks` alone,
with write access, so it reaches no other repository. The image ships
`openssh-client`, GitHub's pinned host keys (`config/github-known-hosts`,
from `https://api.github.com/meta`) and a `core.sshCommand` that uses
`/deploy-keys/tasks`. On the host, once:

```sh
sudo mkdir -p /var/lib/dokku/data/storage/trailmap-deploy-keys
sudo ssh-keygen -t ed25519 -N '' -C trailmap-tasks-push \
  -f /var/lib/dokku/data/storage/trailmap-deploy-keys/tasks
sudo chown -R 1000:1000 /var/lib/dokku/data/storage/trailmap-deploy-keys
sudo chmod 600 /var/lib/dokku/data/storage/trailmap-deploy-keys/tasks
gh repo deploy-key add /var/lib/dokku/data/storage/trailmap-deploy-keys/tasks.pub \
  --repo blazetrailsdev/tasks --allow-write --title trailmap-tasks-push
dokku storage:mount trailmap /var/lib/dokku/data/storage/trailmap-deploy-keys:/deploy-keys:ro
dokku ps:restart trailmap
docker exec trailmap.web.1 sh -c 'git -C "$TASKS_DIR" ls-remote --exit-code origin HEAD'
docker exec trailmap.web.1 sh -c 'git -C "$TASKS_DIR" push --dry-run --quiet origin HEAD:refs/heads/trailmap-push-probe'
```

`ls-remote` proves only read access; the `push --dry-run` is the boot
check's probe (`tasksPushUnreachable`) and fails on a key added without
`--allow-write`. The key is owned by uid 1000, the container's `node` user, because ssh
refuses a private key another user can read.

The handoff order:

1. Give the container a push credential (above).
2. Turn off ringo's hourly ingest/export and its post-merge ingest
   (`ringo-loop-mutations-via-trailmap`).
3. Set `TRAILMAP_TASKS_SYNC=1` and deploy. The boot check proves the
   credential.

Do not let the two schedules overlap. The CLI that ringo runs on the host
does not take the checkout lock, so its runs are not serialized against
trailmap's, and both would commit and push in the same checkout. Between
steps 2 and 3 nothing syncs, and the next hourly run catches up.

**Every trailmap writer of the checkout takes one lock**: `flock(2)` on
`<git common dir>/trailmap-checkout.lock` (`app/models/checkout-lock.ts`, and
`rails/app/models/rfc_status.rb`). The web and worker processes, and both
apps, wait on each other through it, for up to 300s. It needs `flock` and
`timeout` from util-linux and coreutils, which the Debian base image ships.
Each CLI run is bounded by `timeout(1)`: 2 minutes for `ingest`, 5 minutes for
`export` and `new`.

Agents run git in the checkout without that lock, so `ingest` and `export` also
wait up to 30s for `.git/index.lock` to go, and fail, naming the file, when it
does not. A lock that no running git holds is a crashed one's: remove it by hand.

## Verifying the pieces

```sh
# The tasks checkout is writable, as uid 1000, with the expected identity.
dokku enter trailmap web -- sh -lc \
  'cd /home/dean/github/blazetrailsdev/tasks && git commit-tree -m probe $(git rev-parse HEAD^{tree}) | xargs git cat-file commit | head -3'

# The app comes back by itself after a crash. A `docker kill` does NOT prove
# this — dockerd treats it as an intentional stop and skips the restart policy
# — so signal the process from the host's PID namespace instead.
kill -9 "$(docker inspect -f '{{.State.Pid}}' "$(docker ps -q --filter name=trailmap.web.1)")"
```

## Detecting a hang

On 2026-11-25 the web process stopped answering for over 15 minutes and nothing
noticed: the public URL kept answering 302, because Authelia's redirect sits in
front of the app. Two pieces close that.

**The alert.** An Uptime Kuma HTTP monitor that bypasses SSO by asking the web
container directly on the dokku `fleet` network. Kuma has to be on that network
once:

```sh
dokku network:set uptime-kuma attach-post-deploy fleet && dokku ps:rebuild uptime-kuma
```

Then, in Kuma: type HTTP(s), URL `http://trailmap.web:8080/up`, heartbeat
interval 30s, request timeout 10s, retries 2, and the box's notification
attached. `trailmap.web` is the network alias dokku registers for the process
type; the numbered `trailmap.web.1` is renamed during a zero-downtime deploy
and would page on every release. A blocked event loop fails three beats in a row, so it alerts in
about 90 seconds, inside the two-minute bound. `/up` reads no row, so the
monitor measures the listener and the event loop and nothing else; a dead
database is `/up/ready`'s job.

**Where a 504 shows up.** A stalled web process never reaches the middleware
stack, so `public/500.html` never renders and nothing reaches Bugsink. nginx
answers the request itself after `proxy_read_timeout` (60s) with a 502, 503 or
504, and `nginx.conf.sigil` sends all three to an inline page in
`public/500.html`'s look (the status code is kept). Each one is also written to
`/var/log/nginx/<app>-upstream-error.log` on the box, a log that holds nothing
else, so `tail /var/log/nginx/trailmap-upstream-error.log` lists every request
the app never answered. The cause is in `/var/log/nginx/trailmap-error.log`
("upstream timed out"). The Kuma alert above fires for the same stall.

Each line is also a Bugsink event in the `trailmap` project, titled
`nginx 504 GET /path: upstream did not answer` and tagged `status` and
`source=upstream-error.log`, all of one status grouped as one issue. Host nginx
cannot reach `bugsink.web`, so a box cron, `scripts/upstream-error-bugsink.sh
trailmap`, reads the lines added since its last run (offset in
`/var/lib/trailmap-upstream-error/`) and posts one Sentry envelope per line from
a throwaway `curlimages/curl` container on the `fleet` network, to the app's own
`SENTRY_DSN`. Install it as root, once:

```sh
./scripts/upstream-error-bugsink.sh --crontab   # the entry; add it with `crontab -e`
```

The offset advances after each line handled. When Bugsink is unreachable or
answers 429 or 5xx, the run stops and that line is retried the next minute. Any
other 4xx is a line Bugsink will never take: it is written to cron's stderr and
skipped, so it cannot hold back the lines after it. A run holds `flock` on
`<app>.lock`, so a 504 storm that outlasts the minute never posts a line twice,
and a rotated log (new inode) is read from its start. Lines nginx wrote between
the last run and the rotation stay in the rotated file and are never sent: at
most a minute's worth. Query strings are cut from the URL, the referer and the
line before they leave the box.

**The diagnostic, BEFORE any restart.** The image sets
`NODE_OPTIONS=--report-on-signal --report-filename=stdout --report-exclude-env`,
so `SIGUSR2` makes a node process print a report (JavaScript stack, every
active libuv handle and request, heap) to its stdout while JavaScript is
spinning on the main thread. A loop
stuck inside one synchronous native call (an `execSync`, say) prints nothing
until that call returns: the stack is taken by an isolate interrupt, which only
runs between JavaScript instructions. If no report appears, that absence is the
finding. The server is
the node process running tsx's `loader.mjs`; the two above it are wrappers.
There is no `ps` in the image, so find it through `/proc`:

```sh
docker exec trailmap.web.1 sh -c 'for p in /proc/[0-9]*; do grep -qa "loader[.]mjs" $p/cmdline 2>/dev/null && kill -USR2 ${p#/proc/}; done'; sleep 2; dokku logs trailmap -p web -n 3000 > ~/trailmap-hang-$(date -u +%FT%H%MZ).log
```

The bracket keeps the pattern from matching the `sh -c` loop's own command
line, which would otherwise be killed by its own `SIGUSR2` before it reached
the server.

The setting is image-wide, so it also reaches the worker and release
containers. If you ever `dokku config:set NODE_OPTIONS=...` (a heap cap, say),
APPEND to `--report-on-signal --report-filename=stdout --report-exclude-env`.
Replacing it disables the report without any error, and dropping
`--report-exclude-env` puts every secret in the app's environment into
`dokku logs` the next time someone sends `SIGUSR2`.

The report lands in `dokku logs` and survives into the saved file, which the
restart (`dokku ps:restart trailmap web`) does not touch. Its `javascriptStack`
says what was running; `libuv` lists the open sockets, so a pile of held
relays to ringo shows up as one handle per connection.

**A hang with an idle event loop.** If the report shows the loop idle (no
JavaScript on the stack), and lograge's one line per request (written when a
request ENDS, so a hung one has none) stops for every path at once, the
pool threads were held by abandoned requests: the trails Node server hands each
request one of 5 pool threads, and before trails#11027 a request whose client
hung up while it was queued held its thread forever, so once all 5 were held
the server accepted connections and answered none. The fix ships in
`@blazetrails/*` 0.1.0-alpha0.7 and later; check the installed version
(`docker exec trailmap.web.1 grep version node_modules/@blazetrails/rack/package.json`)
before anything else. To prove a build survives it, three runs in a row of

```sh
ab -c 8 -t 5 http://<web container ip>:8080/ && curl -m 5 http://<web container ip>:8080/up
```

must each answer `/up` with 200; before the fix this hung the server within
two or three runs. Production on alpha0.7 passed three in a row on 2026-12-03.

## Gotchas found the hard way

- **Node 26 or newer.** The `@blazetrails/*` packages declare
  `engines.node >=26` (trails#9804), and `@blazetrails/rack` uses duplicate
  named capture groups (ES2025); on Node 20 and 22 it throws a `SyntaxError`
  at import. Node 26 no longer bundles corepack, so the Dockerfile installs
  it with `npm install -g corepack` first. `ARG
NODE_VERSION` in the `Dockerfile`, `.node-version` and CI all say the same
  version.
- **Run as uid 1000.** A commit written as root leaves root-owned objects in
  the bind-mounted tasks checkout that the host's agents cannot then rewrite.

## The Solid Queue worker

The `worker` process (`bin/jobs`) runs config/queue.yml and the recurring
schedule in config/recurring.yml. Its queue is a SQLite database in
`/app/storage`, created by the release task's `db:prepare`.

**A deploy lets a running tasks sync finish.** Two timeouts allow for it:

- `solidQueue.shutdownTimeout` is 120 s (`config/environments/production.ts`,
  and the same in `rails/config/environments/production.rb`). A worker told to
  stop waits this long for its jobs, then releases what is left for the next
  worker to run again. The longest sync up to 2026-12-27 took 35 s, and each of
  its two verbs may wait 30 s more for a held `index.lock`.
- dokku's `stop-timeout-seconds` is 150 s, 30 s for the released jobs and the
  process rows to be written after that. It is a setting of the app on the
  host, not of this repo, and its default is 30 s:

```sh
dokku ps:set trailmap stop-timeout-seconds 150
dokku ps:report trailmap --ps-computed-stop-timeout-seconds
```

Set dokku's **before** deploying a longer `shutdownTimeout`, and keep it the larger.
The other way round dokku kills the worker while it still waits, and the job is
not released: it stays claimed until a supervisor prunes the dead process, which
fails it instead of running it again. Until `bin-jobs-exits-after-its-supervisor-shuts-down`
(RFC 0351) lands in trails, `bin/jobs` stays up after its supervisor has finished,
so expect a stopped worker to take the whole 150 s; `ps:stop` and `ps:restart` wait for it.
`StatsSyncJob` runs for minutes, so a deploy still cuts it off, 120 s after the
stop instead of 5 s, and the next worker runs it again.

**Before anything below, compare `stats.db` with the schema.** The migration
adopts any file with a `sync_log` table as it stands and repairs nothing, so a
missing column would only surface when a sync fails. Migrate an empty scratch
file from a checkout and diff it against `stats.db`; `pr_readmes`, abandoned, is
the one expected difference. Production's `db:prepare` covers every database, so
give it a throwaway Postgres: the SQLite files it writes are the checkout's own
`storage/`, any seeds go to that throwaway hub (nothing seeds the task domain), and
with `TASKS_DATABASE` unset nothing live is touched.

```sh
docker run -d --rm --name stats-check -e POSTGRES_PASSWORD=p -p 127.0.0.1:55449:5432 postgres:16
sleep 6
env -u TASKS_DATABASE -u STATS_DB TRAILS_ENV=production NODE_ENV=production \
  STATS_SYNC_DB="$PWD/scratch.db" \
  HUB_DATABASE_URL=postgres://postgres:p@127.0.0.1:55449/postgres \
  pnpm exec trails db:prepare
docker rm -f stats-check
columns() { sqlite3 -readonly "$1" "SELECT m.name || '.' || p.name FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT IN ('schema_migrations', 'ar_internal_metadata') ORDER BY 1"; }
diff <(columns /home/dean/github/blazetrailsdev/stats.db) <(columns scratch.db)
rm scratch.db*
```

```sh
# Owned by uid 1000, the container's user, and mounted before the first deploy
# so the release container can create the database.
sudo mkdir -p /var/lib/dokku/data/storage/trailmap-queue
sudo chown 1000:1000 /var/lib/dokku/data/storage/trailmap-queue
dokku storage:mount trailmap /var/lib/dokku/data/storage/trailmap-queue:/app/storage

# The paths below need the read-write parent-directory mount from "First-time
# setup", already in place on this host (`dokku storage:list trailmap`). Add it
# only on a new host. The host's dean is uid 1000, the container's user, so the
# worker can write the seeded file and its -wal and -shm siblings.
#   dokku storage:mount trailmap \
#     /home/dean/github/blazetrailsdev:/home/dean/github/blazetrailsdev

# Seed the job's database from stats.db, once, so the first run syncs only what
# is new rather than refilling 8 GB from GitHub. The script stamps
# schema_migrations from db/stats-sync-migrate (without that stamp `db:prepare`
# DROPS every table in the copy) and refuses a target that already exists.
scripts/seed-stats-job-db.sh /home/dean/github/blazetrailsdev/stats.db \
  /home/dean/github/blazetrailsdev/stats-job.db

dokku config:set --no-restart trailmap \
  GH_TOKEN=<token with read access to every repository it syncs> \
  STATS_SYNC_DB=/home/dean/github/blazetrailsdev/stats-job.db \
  STATS_SYNC_LOG=/home/dean/github/blazetrailsdev/stats-sync-job.log

# GH_TOKEN also serves /releases: what would ship, main's CI, and a run's tag
# and publish. Without it GitHub allows the page 60 requests an hour.

# Deploy before scaling. `ps:scale` alone does not run the release task, so the
# queue file gets no tables and the worker crashes at boot (2026-11-02).
# `ps:rebuild` does run it: it creates the solid_queue_* tables and replaces
# `web` with a container that has the mount (verified 2026-11-04). It starts a
# worker only if a scale is already recorded; on a new host the worker starts at
# the `ps:scale` below. It rebuilds the last pushed source; a normal `git push`
# deploy does the same job when there are new commits.
dokku ps:rebuild trailmap

# Must list solid_queue_jobs and the other solid_queue_* tables. Empty output
# means the release task did not run: do not scale.
sqlite3 -readonly /var/lib/dokku/data/storage/trailmap-queue/production_queue.sqlite3 .tables
dokku ps:scale trailmap worker=1
```

Seed and stamp before the first deploy that sets `STATS_SYNC_DB`: the release task
runs `db:prepare` on that file, an unstamped one is wiped, and a missing one gets
empty tables and a sync from scratch.

`STATS_SYNC_REPOS` lists the repositories to sync, `owner/repo` names separated by
commas. Unset, the job syncs trails alone; set, the list is exactly what it names, so
keep `blazetrailsdev/trails` in it. They run one after another in one job, and an error
in one is logged and does not stop the rest, though the run still ends as failed. Each
has its own batch caps and an equal share of the time left; the API budget is the
token's, so a different one goes first each hour. A repository whose CI does not
write the published `@blazetrails/parity` layout needs an entry in
`lib/stats-sync/repository-layout.ts`.

`StatsSyncJob` runs at 03:00 America/Detroit, three hours ahead of the crontab
so the two do not draw on the same GitHub API budget at once. During the trial it writes
`stats-job.db` beside the crontab's `stats.db`, and its own log, so the crontab
keeps running and neither can hide a gap in the other. Each run ends in a
`[cron-wrapper] ok` line or a `[cron-wrapper] stats sync failed ...` line. A
run that fails after its retries also mails `EMAIL`, as the wrapper's msmtp alert
did, over SMTP to the relay the host's `~/.msmtprc` names. An unset `EMAIL`, or a
relay that refuses, adds one line to the log and never hides the sync's error:

```sh
dokku config:set --no-restart trailmap EMAIL=<alert address> \
  SMTP_ADDRESS=<relay host> SMTP_PORT=587 SMTP_USER_NAME=<user> SMTP_PASSWORD=<password>
```

btwhooks' stats watcher (`webhook/statssync.go`) reads `STATS_SYNC_LOG`. Point it at
the job's log before the crontab entry goes. The job writes its run headers in whole
seconds because the watcher's header pattern rejects a fractional second:

```sh
dokku config:set btwhooks STATS_SYNC_LOG=/home/dean/github/blazetrailsdev/stats-sync-job.log
```

Pages
already read the job's file (`STATS_DB`, above). Once the trial holds up, remove
the crontab entry (`stats-sync-cron-cutover`, which waits on ringo's repoint).
`stats.db` then stops changing. Ringo reads its report cards and parity pages
through `statsDBPath()` (`webhook/parity.go`), which honours `STATS_DB`, so it
is pointed at the job's file too (ringo only reads it; the crontab writes
`stats.db` from the host, not through ringo):

```sh
dokku config:set btwhooks STATS_DB=/home/dean/github/blazetrailsdev/stats-job.db
```

Before `STATS_SYNC_REPOS` names a second repository, the deployed ringo must
include its commit a4d8104, which makes the parity, velocity and session-cost
queries read one repository's rows. An older ringo would mix the repositories'
`all` totals, and `gate:parity` would fail although trailmap was right.

Deleting `stats.db` becomes safe once three things hold: ringo's
`dokku config:show btwhooks` names `stats-job.db`, the crontab entry is gone,
and nothing on the box opens it (`fuser stats.db` prints nothing). Until then
keep it: it is the crontab's output and ringo's fallback default.

### Compare before cutover

`scripts/compare-stats-dbs.sh stats.db stats-job.db` compares the two files row by
row: every shared table, over its shared columns except `id`. Run on 2026-11-08,
after the job's 03:00 run (queue job 6, the sixth daily 08:00Z run in a row, none
failed or blocked, the `StatsSyncJob/stats_sync` semaphore taken and released) and
the crontab's 06:00 run, 19 of 24 shared tables matched exactly, including
`pull_requests`, `workflow_*`, `raw_job_logs` and `test_compare_stats`. Every
difference had a cause:

- `api_compare_stats`, `api_compare_privates_stats`: +330 rows in the job, the
  hyphenated `api:compare` keys only the job parses (trailmap#127).
- `pr_files` (5 rows), `pr_timeline_events` (+11): PRs 9777 and 9826, which the
  crontab synced before they merged and the job synced after. The job holds the
  final state.
- `expired_job_logs` (`checked_at`), `sync_log`: each run stamps its own time.

Not reproduced in those six runs: the `gh pr list` failure seen once in an
overlapping E2E run.

### trails tracking

trailmap installs `@blazetrails/*` from npm, so it no longer tracks trails
`main`: `pnpm trails:track` and the tarball vendoring it drove are gone, and the
host crontab's `scripts/track-trails-cron.sh` entry is removed with them.

## Preview apps

A PR labelled `preview` gets its own dokku app, `trailmap-pr-<N>`, at
`https://trailmap-pr-<N>.deanoftech.com`, built from the PR's head and
serving **copies of production's data**, the hub included. It exists so a
reviewer can use the pages a PR changes without running it, so a PR's
screenshots can be shot against it, and so a PR's migrations run against real
data before they reach production.

btwhooks drives it from GitHub's `pull_request` events: the label going on
runs `scripts/preview.sh up <N> <sha>`, a push to a labelled PR runs it again
with the new head, and the label coming off or the PR closing runs
`scripts/preview.sh down <N>`. The script is the whole recipe. btwhooks only
decides when to run it, so a PR that changes how trailmap deploys changes its
preview in the same diff.

The script also keeps the link in the PR's body: a block between
`<!-- trailmap-preview -->` markers at the end of the body, rewritten in place
on every `up` (the URL and the deployed sha) and `down` ("torn down"), so it
appears once however often the PR is pushed. It runs through `gh` as the box's
user, and a failed edit is reported without failing the deploy.

### What a preview may touch

Nothing in production can be written. Every database a preview opens is its
own copy, so the PR's code is never trusted to behave, and the PR's code is
the thing under review:

| Data                                    | In a preview                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hub (Postgres)                          | `trailmap-pr-<N>-hub`, a dokku postgres service cloned from `trailmap-hub` (`postgres:export \| postgres:import`) on the first deploy and whenever the PR's migrations change, and linked as `HUB_DATABASE`                                                                                                                                                                                                                                                          |
| `tasks.db`, `stats.db`, `stats-sync.db` | `sqlite3 .backup` copies, taken when the hub is cloned, into `~/.trailmap-previews/pr-<N>/`                                                                                                                                                                                                                                                                                                                                                                          |
| Tasks checkout, audits                  | the production paths, mounted `:ro`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `settings`                              | emptied in the clone after import. It is where an operator points trailmap at something outside itself (today `ringo_base`, production's fleet), and every outbound call the application makes resolves through it. It is emptied again after the release task, because a PR's migration may seed a row, and then checked; a preview still holding one is stopped. With no row and no `RINGO_BASE`, the fleet relay, deploys and sessions pages have nothing to call |
| ringo                                   | `RINGO_BASE=http://ringo-readonly.web:8080`, a GET-only proxy (below); never the `fleet` network |
| Mail, `GH_TOKEN`                        | not configured                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Web push                                | a VAPID key pair of the preview's own, made by `scripts/vapid-keys.sh` on the first deploy and kept (`VAPID_SUBJECT` is the preview's URL). Never production's pair, so a preview cannot sign a push to a browser that subscribed to production. `/push-test` works there: it posts only to the browser push services in `config/web-push.ts`, and stores nothing. Production's `push_subscriptions` come with the cloned hub, but release events are pushed only to subscriptions made with the app's own public key, so a preview reaches none of them |

**Migrations are tested, and data is kept otherwise.** Each copy is keyed on
one migration directory's git tree id at the PR's head: the hub, with
`tasks.db` beside it, on `db/hub-migrate`; the stats database on
`db/stats-sync-migrate`. A copy whose key is unchanged is kept, with whatever
a reviewer did in it, and the release task has nothing to run there. A copy
whose key changed, or that does not exist, or whose last run did not finish
(the keys are removed before every push and written back only after a
verified deploy), is taken from production again, so the PR's migrations run
on real data and never on the half-migrated result of an earlier push.
`db/migrate` is deliberately not part of any key: the task domain's `primary`
is `databaseTasks: false`, so the release task never touches `tasks.db`,
whose history belongs to the tasks CLI. A PR whose migration fails also fails
its preview deploy, and the deploy log says why.

**Copies are copy-on-write clones.** `/home` is btrfs, and a SQLite copy is
`cp --reflink` of the database and its `-wal`, taken while holding
production's write lock (`BEGIN IMMEDIATE`, then `ROLLBACK`: no write
reaches production). The 8.9 GB stats database clones in under a second and
shares all but a few MB of its extents with production's. Production points
`STATS_DB` and `STATS_SYNC_DB` at one file, and a preview gets one copy for
both. Off a reflink filesystem the script falls back to `sqlite3 .backup`.

Production's hub is only ever read, by `pg_dump`, which takes a consistent
snapshot without blocking writers. `down` destroys the app, its hub service,
its SQLite copies and its DNS record.

**Cancelling.** Killing a `git push` does not stop the deploy: dokku's build
keeps running on the server, holding the app's lock, and goes on to release.
Each `up` and `down` therefore starts with `dokku builds:cancel`, so a
superseded run's build dies before the next one pushes. The old container
serves until the new one replaces it.

### Driven by btwhooks

btwhooks (`webhook/previews.go`) runs the script for the repos in its
`PREVIEW_REPOS`. Adding the `preview` label deploys the PR's head; a push to
a labelled PR redeploys; removing the label or closing the PR runs `down`.
The script runs on the host with dokku access, so where it is read from is
the trust line: a PR whose head branch is in this repository runs
`scripts/preview.sh` from its own head (up and down), so a change to the
script is exercised on that PR's preview before it merges. Only someone with
push access can put a commit there. A PR from a fork, and `sweep`, read it
from `origin/main`: a fork's author is not trusted with the host, and a push
to a labelled fork PR would otherwise run their script on the next deploy.
Each PR has one slot, and the newest
request wins: a request that arrives while one is running replaces any
waiting one, and kills the running one if its log has not reached
`-----> Releasing`. At most two preview builds run at once; teardowns are
not counted. Runs appear on the btwhooks Deploys page and on trailmap's
`/deploys` tab, tagged `preview`, `preview teardown` or `preview sweep`, and a
successful preview links its address.

**Cleaning up.** `scripts/preview.sh sweep` tears down every preview whose PR
is closed, no longer labelled `preview`, or does not exist. It finds previews
by every trace `down` removes (the app, the hub service, the data directory,
the DNS record), so one that half-failed to come up or go away is still found,
and it leaves alone any PR whose state GitHub did not answer for. btwhooks runs
it two minutes after it starts, which catches webhooks missed while it was
down, and every six hours after, skipping a sweep while a preview run is in
flight. Run it by hand on the box for the same thing at once.

`worker` is scaled to 0. It is the only process that runs jobs (the web
process enqueues into its own container-local queue), so no job, and so no
mail, runs in a preview. `TRAILMAP_PREVIEW=<N>` puts a banner over every page
naming the PR, in both apps, and turns the fleet controls off (below).

**Decided: a preview runs no worker, for any job.** A worker restricted to
"safe" queues would still run whatever the PR's code enqueues on them, against
copied production data, and the guarantee above is by construction, never by
trusting the PR's code. A queue configuration that drops `config/recurring.yml`
and leaves mail unconfigured removes two known effects, not the unknown ones.
So the push test page keeps waiting its `delay` inside the request
(`rails/DEVIATIONS.md` has the cost), which also lets it report what the push
service answered. A feature that must run in a job is tried in development, not
on a preview.

### Previews read ringo through a GET-only proxy

`/deploys`, `/sessions` and the fleet pages need ringo. A preview never joins
`fleet`, where `btwhooks.web` resolves, so it reads ringo through
`ringo-readonly`: a stock nginx app on both `fleet` and a `previews` network,
configured by `config/ringo-readonly/default.conf`.

- **An allowlist, not every GET.** Only the paths trailmap reads pass, and
  only as GET/HEAD (`limit_except GET`); everything else is a 403, so reads
  trailmap has no use for stay off the previews network.
  `test/config/ringo-readonly.test.ts` holds the list to `FLEET_READS` and to
  the relays that ask for the rest. `/events` has a location of its own, the
  only one with an hour's read timeout and no buffering.
- **Every GET ringo serves is side-effect free**, read at btwebooks main
  `18c0fb6`: each handler `main.go` mounts that writes, spawns or sends
  (`/sessions/enroll`, `/sessions/backfill`, `/spawnloop/cost/rescan`,
  `/spawn` among them) answers GET, PUT and DELETE with 405 before it acts.
  `webhook/methods_test.go` (`3c58fd3`, `954e63e` and `46f9b48` on branch `ringo-audits-and-methods`,
  not yet on main) tests that for each `webhook` handler; the handlers
  written inline in `main.go` (`/refresh-github`, `/refresh-usage`,
  `/drain-one`, `/drain`, `/pause`, `/agent/setup`, `/link-pane`,
  `/ci-fixer/resolve`, `/reload-messages`) were read, not tested; with no
  usage gate configured, `/refresh-usage`, `/drain-one`, `/drain` and `/pause`
  answer 503 before the method check, which acts on nothing either.
- **What was audited**, each handler read at btwebooks `76509fd` (and
  `7c1db20` for the two trust reads, not yet on main):

  | Path | Handler | On GET |
  | --- | --- | --- |
  | `/events` | `dashboard.ServeEvents` | stream only |
  | `/pane/<n>/screen` | `PaneScreens.ServeHTTP` | GET/HEAD only; reads tmux |
  | `/api/sessions`, `/status`, `/timeline` | `SessionStore.HandleSessions*API` | read the archive index |
  | `/sessions/file` | `SessionStore.HandleSessionFile` | opens one archive file read-only |
  | `/api/deploys`, `/deploys/output` | `DeployStore.HandleDeploysAPI`, `HandleDeployLog` | read the run list and a log |
  | `/api/releases`, `/releases/output` | ringo's release runner (story `ringo-release-runner`, whose acceptance requires both to be side-effect-free GETs) | read the run list and a log |
  | `/reviewer/list` | `Handler.HandleReviewerList` | GET only; reads the store |
  | `/usage-status`, `/codex-usage-status` | inline in `main.go` | read the gate |
  | `/ask/list` | `AskRelay.HandleList` | reads pending asks |
  | `/reviewer/drain-status`, `/broadcast/targets` | `Handler` | read state |
  | `/spawnloop/config`, `/reviewer/config` | `SpawnLoop.HandleConfig`, `ReviewerStore.HandleReviewerConfig` | GET reads; only POST writes |
  | `/api/external-prs`, `/api/external-reviews` | `ExternalInbox.HandlePRs`, `ExternalReviews.HandleDrafts` | read the inbox and a draft file |
  | `/api/pr-trust`, `/api/external-on-trusted` | `PRTrustGrants.HandleGrants`, `Handler.HandleOnTrusted` | GET reads; only POST grants |
  | `/claude-status`, `/github-status`, `/codex-status` | inline in `main.go` | GET reads the cached feed; only POST fetches |
  | `/cpu` | inline in `main.go` (btwebooks `e62c636`) | reads the monitor's cached sample, on any method |

  A path added to the list is audited the same way, and the commit named here.
- **The application says so too.** With `TRAILMAP_PREVIEW` set, both apps
  answer `fleet#control`, `#message` and `#keys` with 403 before calling
  ringo, hide those controls, and the banner says the fleet controls are off.
- `preview.sh` sets `RINGO_BASE` and joins `previews` only when the
  `ringo-readonly` app exists; otherwise a preview has no ringo, as before.
  A same-repo PR runs `preview.sh` from its own head, so it gets the proxy
  as soon as its branch carries this script; a fork PR gets it once this is
  on `origin/main`. An already-running preview picks it up on its next push. dokku registers
  `ringo-readonly.web` on each network the app joins, so the name resolves
  on `previews`, while `btwhooks.web` (on `fleet` only) never does.

One-time setup on dokku 0.38.34 (`storage:create` is recent), on the box, as the deploy user (in the `dokku` group; no
`sudo`). Run in this order: the conf must exist before the first deploy, or
Docker creates the mount point as a root-owned directory and nginx never
starts.

```sh
dokku network:create previews
# 1. The conf, first: a group-writable storage dir the deploy user can cp into.
dokku storage:create ringo-readonly-conf --mode 0775
cp config/ringo-readonly/default.conf /var/lib/dokku/data/storage/ringo-readonly-conf/default.conf
# 2. The app. apps:create renders a public vhost AND creates
#    ringo-readonly.deanoftech.com in Route53; undo both.
dokku apps:create ringo-readonly
echo y | dokku dns:records:delete ringo-readonly.deanoftech.com A   # the box's zone; it asks to confirm
dokku domains:disable ringo-readonly
dokku proxy:disable ringo-readonly              # no host listener at all; reached by network alias only
# 3. Mount the directory, not the file, so a missing file can never become a directory.
dokku storage:mount ringo-readonly /var/lib/dokku/data/storage/ringo-readonly-conf:/etc/nginx/conf.d:ro
dokku network:set ringo-readonly attach-post-deploy fleet previews   # two arguments, not one quoted string
dokku ps:set ringo-readonly restart-policy unless-stopped
dokku git:from-image ringo-readonly nginx:1.27-alpine
docker exec ringo-readonly.web.1 nginx -t      # must say "successful"
```

If `git:from-image` fails, run it again rather than `ps:rebuild`: a failed
first deploy stores no commit, and `ps:rebuild` then says "no commits stored at
trunk". Checked end to end on a scratch app name (`rr-scratch`), which was then
destroyed, along with its storage and its Route53 record.

After changing the conf, `cp` it again and `dokku ps:restart ringo-readonly`.

**Production predates this recipe** (as of trailmap#248): it mounts the file
`/home/dokku/ringo-readonly/default.conf`, and its DNS record and proxy are
still in place. Until it is migrated, a conf change is copied there through a
container, since the directory is dokku's and not the deploy user's:

```sh
docker run --rm -v /home/dokku/ringo-readonly:/d -v "$PWD/config/ringo-readonly":/s:ro alpine cp /s/default.conf /d/default.conf
dokku ps:restart ringo-readonly
```

To migrate it once:

```sh
dokku storage:unmount ringo-readonly /home/dokku/ringo-readonly/default.conf:/etc/nginx/conf.d/default.conf:ro
dokku storage:create ringo-readonly-conf --mode 0775
cp config/ringo-readonly/default.conf /var/lib/dokku/data/storage/ringo-readonly-conf/default.conf
dokku storage:mount ringo-readonly /var/lib/dokku/data/storage/ringo-readonly-conf:/etc/nginx/conf.d:ro
echo y | dokku dns:records:delete ringo-readonly.deanoftech.com A
dokku proxy:disable ringo-readonly
dokku ps:rebuild ringo-readonly
docker exec ringo-readonly.web.1 nginx -t
```

### nginx: a preview must never take production down

**It did, once.** A new dokku app whose Dockerfile EXPOSEs 8080 gets the
default port map `http:8080:8080`, which renders `listen 8080` on every
interface. That collides with production's `127.0.0.1:8080` loopback API. A
failed reload keeps the old config serving, so nothing looked wrong until
nginx's next full restart could not bind, and production went down with it.
Four things now stop that, each on its own:

1. **`preview.sh` pins the port map** (`http:80:8080`, plus `https:443:8080`
   once a certificate exists) before every push, and refuses to push if the
   pin did not take.
2. **The sigil renders http/https server blocks for ports 80 and 443 only**,
   in both `nginx.conf.sigil` and `rails/nginx.conf.sigil`, so no port map
   can render such a listener for any app. `scripts/check-nginx-sigil.sh`
   (rule 4, with a self-test) fails CI if that restriction is lost.
3. **The loopback API block renders for the `trailmap` app only**, so a
   preview can never emit a second `listen 127.0.0.1:8080`. `PROD_APP` in the
   script is fixed to that name for the same reason.
4. **After every deploy, `preview.sh` checks nginx itself.** The preview's
   rendered config must listen on 80 and 443 only, `/var/log/nginx/error.log`
   (and `error.log.1`, in case it rotated) must be readable and hold no `[emerg]` since the run started, and production's
   `127.0.0.1:8080` listener must still be bound. On any miss it runs `down`,
   which removes the preview's config, and fails, naming the smoke check to
   run against production.

### One-time setup

None. Every `up` runs `dns:apps:enable` and `dns:apps:sync` for the app, so
the box's dokku `dns` plugin (Route53, zone `deanoftech.com`) creates
`<app>.deanoftech.com` if it is missing. The plugin's create trigger is not
relied on: a first run cancelled right after `apps:create` left #199's app
outside DNS management with no record. A failed sync only warns, as
`letsencrypt:enable` does, so a Route53 hiccup does not fail a redeploy whose
record already exists. A preview's name resolves without a wildcard record. Once it does, the
preview gets its own Let's Encrypt certificate (HTTP-01). `down` deletes that
one record by name: the plugin only queues a destroyed app's record, and
`dns:sync:deletions --force` would also delete every other queued record. The
postgres plugin creates, links and destroys each preview's hub service.
