# Deploying the Rails twin

`rails/` deploys as its own dokku app, **`trailmap-rails`**, beside `trailmap`
and on the same box. It exists so `rails/script/tandem` can compare the two
apps against the live databases on a schedule (../CLAUDE.md, "`rails/` is the
same site in Rails"). docs/deploy.md is the trails app's runbook; this file
records only what differs.

| | `trailmap` | `trailmap-rails` |
| --- | --- | --- |
| Image | `Dockerfile` | `rails/Dockerfile`, built from the repo root |
| Public vhost | `trailmap.deanoftech.com` | `trailmap-rails.deanoftech.com` (needs a DNS record) |
| Loopback API | `127.0.0.1:8080` | `127.0.0.1:8081` |
| `tasks.db` | read-write | **read-only** (`readonly: true`, SQLite enforces it) |
| Hub | `trailmap-hub`, linked as `HUB_DATABASE` | the same service, the same link alias |

## Why read-only

The Rails mutation API works, and the trails one refuses every request outside
`test` (rails/DEVIATIONS.md). Deployed read-write, the Rails app would quietly
become the only working writer to the CLI's live database. So production opens
`tasks.db` read-only, and a mutation verb answers 500
`SQLite3::ReadOnlyException` with nothing written. That lifts when both apps'
writers are fixed and compared.

The bind mount is the same writable directory trailmap mounts. SQLite needs
the directory writable for the WAL `-shm` file even when nothing is written.

## Why the repo root is the build context

The stylesheet, the fleet scripts and ringo's chart engine are symlinks from
`rails/` into the trails app, so a build that only sees `rails/` would ship
them dangling. The two images share that context **and the root
`.dockerignore`**. A `rails/Dockerfile.dockerignore` would never be read: dokku
(builder-dockerfile `post-extract`) moves `rails/Dockerfile` to `./Dockerfile`
before building, so BuildKit looks for an ignore file beside the root. Until
2026-12-04 the root file excluded `rails/`, and every twin build since dokku's
2026-10-29 upgrade failed on `COPY rails/ ./` ("/rails": not found) while the
twin kept serving its 2026-10-26 image. The trails Dockerfile now deletes
`rails/` in its build stage instead. dokku is pointed at the subdirectory's
files explicitly:

```sh
dokku apps:create trailmap-rails
dokku builder-dockerfile:set trailmap-rails dockerfile-path rails/Dockerfile
dokku ps:set trailmap-rails procfile-path rails/Procfile
dokku app-json:set trailmap-rails appjson-path rails/app.json
dokku nginx:set trailmap-rails nginx-conf-sigil-path rails/nginx.conf.sigil
dokku ps:set trailmap-rails restart-policy on-failure:10
# Explicit: the loopback block proxies to the `trailmap-rails-8080` upstream,
# and without a map dokku assumes 5000 and the sigil fails `nginx -t`.
dokku ports:set trailmap-rails http:80:8080
```

## Configuration

The same environment as trailmap, except the secret, which each app gets its
own of:

```sh
dokku storage:mount trailmap-rails /home/dean/github/blazetrailsdev:/home/dean/github/blazetrailsdev
for key in TASKS_DATABASE TASKS_DIR STATS_DB RINGO_BASE; do
  dokku config:set --no-restart trailmap-rails "$key=$(dokku config:get trailmap "$key")"
done
dokku config:set --no-restart trailmap-rails SECRET_KEY_BASE="$(openssl rand -hex 64)"
dokku network:set trailmap-rails attach-post-deploy fleet
dokku postgres:link trailmap-hub trailmap-rails --alias HUB_DATABASE --no-restart
dokku domains:set trailmap-rails trailmap-rails.deanoftech.com
dokku sso:protect trailmap-rails
```

### A failed release mails, as trailmap's does

`rails/Procfile`'s `release` runs the trails app's `bin/release`, which mails
the task's last lines to `EMAIL` when it fails. With no `EMAIL` or no
`SMTP_ADDRESS` it mails nobody and says nothing, so a refused twin release goes
unnoticed (trailmap#180). The twin borrows trailmap's relay settings. The
release container joins only `attach-post-create` networks, so the relay's
network goes there and not in `attach-post-deploy`. Otherwise `bin/release` gets
`curl: (6) Could not resolve host` (docs/deploy.md, "The release container is
on `attach-post-create` networks only"):

```sh
dokku config:export --format=envfile trailmap \
  | grep -E '^(EMAIL|SMTP_ADDRESS|SMTP_PORT)=' \
  | dokku config:import --no-restart trailmap-rails -
dokku network:set trailmap-rails attach-post-create dokku.mail.default
```

Both apply from the next deploy on.

**The drill** (run 2026-12-04, trailmap#243): push the deployed commit plus
one hub migration that raises, and expect dokku to refuse it:

```sh
blob=$(git hash-object -w --stdin <<'RB'
class ReleaseAlertDrill < ActiveRecord::Migration[8.0]
  def up
    raise "release-alert drill: this migration fails on purpose"
  end
end
RB
)
export GIT_INDEX_FILE=$(mktemp -u)
git read-tree "$sha"
git update-index --add --cacheinfo "100644,$blob,rails/db/hub_migrate/$(date -u +%Y%m%d%H%M%S)_release_alert_drill.rb"
broken=$(git commit-tree "$(git write-tree)" -p "$sha" -m "drill: a hub migration that fails on purpose")
unset GIT_INDEX_FILE
git push -f dokku@localhost:trailmap-rails "$broken:refs/heads/trunk"   # declined
```

It passes when the release task fails on that migration, the relay logs
`status=sent` (`docker logs dokku.mail.default`), and `trailmap-rails.web.1`
has the id it had before. Afterwards:

- **Put `GIT_REV` back.** dokku sets it to the refused commit even though the
  git ref and the container stay put:
  `dokku config:set --no-restart trailmap-rails GIT_REV=<deployed sha>`.
- **Check the hub is untouched.** The raise runs before any DDL, inside the
  migration's transaction, so no `schema_migrations` row should name the
  drill's version.

It runs against the real twin, not a scratch app.
`scripts/drill-release-alert.sh` cannot do it (it builds previews of the
trails app only). A scratch twin would need a hub that is BEHIND the code: on
an empty hub `db:prepare` loads the schema and runs no migration, so the drill
migration would never run (scripts/smoke-image.sh says the same of the trails
app). A behind hub means a copy of `trailmap-hub`, and this way the release
fails before touching the real one.

The hub is SHARED. `rails/Procfile`'s `release` runs `bin/rails db:prepare`,
which touches only the hub and the queue (the other two databases are
`database_tasks: false` in production). The migration versions are identical in both apps, so
whichever deploys second finds nothing to do. A hub migration therefore lands
in both apps in the same PR.

`domains:set` creates the DNS record itself on this box (dokku's DNS
plugin). Then TLS, which adds `https:443:8080` to the port map:
`dokku letsencrypt:enable trailmap-rails`.

## Deploying

From a checkout, any branch:

```sh
git remote add dokku-rails dokku@localhost:trailmap-rails
git push dokku-rails HEAD:trunk   # this box deploys from `trunk`
```

`scripts/deploy.sh` does this after every `trailmap` deploy, force-pushing
the same `origin/main` sha trailmap shipped (`ps:rebuild` when the twin is
already at it), and fails when the twin's container was not replaced or its
`GIT_REV` is not that sha.

ringo's merge deploy runs `scripts/deploy.sh` from a detached worktree of the
merged sha whenever the repo ships one. Until it did, it ran a bare
`git push dokku`, which never reached the twin step: on 2026-12-03 the twin
was nine days behind. `scripts/bench-rails-vs-trails.mjs` refuses to compare
two containers on different `GIT_REV`s (`--allow-mixed-sha` overrides).

## Checks

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8081/up   # 200
curl -s http://127.0.0.1:8081/stories/ready | head -c 200             # JSON
rails/script/tandem --trails http://127.0.0.1:8080 --rails http://127.0.0.1:8081
```

`rails/script/tandem-cron` runs that comparison hourly from the host crontab
and appends to `~/github/blazetrailsdev/tandem.log`.

## The Solid Queue worker

`bin/jobs` is declared as the `worker` process and left at scale 0. Before
scaling it, mount a directory owned by uid 1000 on `/app/rails/storage`: a release
container's writes are discarded, so `db:prepare` creates
`storage/production_queue.sqlite3` only on a mount. The Rails app has no recurring
job; `StatsSyncJob` stays TypeScript only.
