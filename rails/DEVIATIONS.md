# Where the trails app and the Rails app differ

Each entry is somewhere the two apps cannot be written the same way, or a
defect that porting the app turned up. ../CLAUDE.md, "`rails/` is the same site
in Rails", says what this file is for. An entry is one of three kinds:

- **trails**: trails behaves differently from Rails 8.0.2. A trails story to
  file, or one already filed.
- **app**: a defect in trailmap itself, which both frameworks reproduce.
- **language**: JavaScript and Ruby differ, and the port has to bridge it to
  produce the same output. These are permanent, and each has one helper.

`script/tandem` is the check: every path it compares must answer identically,
apart from the differences it lists in `INTENDED`.

## Found by the port (open)

### trails: prepare callbacks are not awaited

trails' reloader runs `toPrepare` blocks synchronously (`Reloader.prepareBang`),
and the finisher's `run_prepare_callbacks` does not await them, while
`establishConnection` is async and registers its pool only after its first
await. Rails' `to_prepare` and `establish_connection` are both synchronous, so a
connection made there is in place when the block returns.
`config/initializers/stats-sync-database.ts` starts it without awaiting. Story
to file: boot awaits prepare callbacks that return a promise.

### trails: Devise's controller helpers are actions

`DeviseController`'s `resource`, `setFlashMessage` and the rest are `protected`
in TypeScript only, so `actionMethods` lists them; in Ruby they are not actions.
No route here names them. `test/controllers/action-methods.test.ts` skips what a
gem's controller hands its subclass until they are hidden at runtime (story
`devise-controller-helpers-are-not-actions`).

### trails: route helpers have no generated types

`ApplicationController` declares each route helper it calls by hand, as
`(...args: unknown[]) => string`, because trails installs them at runtime and
emits no types. A renamed `as:` compiles and fails at request time. Rails has
no equivalent problem. Story to file: generate the helper types from the route
table.

### trails: a serialized job's `timezone` is null

`TandemProbeJob.new(...).serialize` writes `"timezone": "UTC"` in Rails and
`"timezone": null` in trails (test/fixtures/solid-queue). Both sides run either
payload, because Active Job treats a blank zone as "leave it alone", but the two
artefacts are not byte-identical. Story to file: trails serializes `Time.zone`.

### trails: `config.x` reads empty in the development server

`config/application.ts` sets `config.x.tasks.dir = env.TASKS_DIR` in the
application class's static block. Booting through `config/environment` in a
plain `tsx` process keeps the value. Under `bin/trails server` (development,
Vite, reloading on), requests read it as unset, although the process
environment carries `TASKS_DIR`. Every page then says "TASKS_DIR names no tasks
checkout", `/up/ready` fails `checkout` and `git_identity`, and search matches
titles only. Production hides the problem, because `TASKS_DATABASE` there ends
in `.git/tasks.db` and `tasksContentDir()` derives the checkout from it.

Reproduced 2026-10-26 with `TASKS_DIR` set and a `TASKS_DATABASE` that is not
`<checkout>/.git/tasks.db`. Root cause not verified. A second module instance
of the application under Vite's SSR graph is the first suspect.

### trails: a production-mode server never answered a request

`NODE_ENV=production bin/trails server -p 4101` against the same databases
logged that it was listening, then held every connection open without
answering, `/up` included. Seen once, locally, and not investigated. The
deployed image builds its assets first (`scripts/build-assets.sh`), which this
run skipped, so that is the first thing to rule out.

### trails: a non-action helper is `_`-prefixed, not `private`

Rails keeps `require_loopback`, `render_server_error` and every other
controller helper under `private`, which takes them out of `action_methods`.
TypeScript's `private` leaves nothing at run time, so trails' `actionMethods`
would list them. The trails app spells them `_requireLoopback`,
`_renderServerError` and so on, which is trails' own spelling for a
non-action helper (trails#9833). `before_action :require_loopback` is
`beforeAction(":_requireLoopback")`.

### trails: no `Rails::PwaController`, so the manifest is a static file

Rails 8 serves the manifest and service worker from `Rails::PwaController`
(`get "manifest" => "rails/pwa#manifest"`, views in `app/views/pwa/`). trails
has none, so the trails app serves both from `public/`, and the Rails app does
the same to keep one set of bytes (`rails/public/service-worker.js` came first).
Story: `pwa-controller-serves-manifest-and-service-worker`. As a static file the
manifest is `text/plain` on both sides: Rack 3's `Rack::Mime` has no
`.webmanifest` entry either, so `script/tandem` reports it SAME. Rails' own
route would answer `application/json`.

## trails differs from Rails

- **Production request lines.** Both apps log one lograge line per request
  (`config.lograge.enabled` in `production`). Rails prefixes it with the request
  id, from `config.log_tags`; the trails app has not adopted `logTags`
  (`config/environments/production.ts`). `allocations=` is always 0 in trails:
  Node has no counter for `ActiveSupport::Notifications::Event#allocations`.
- **The health check.** trails names its framework namespace `Trails`
  (trails#9650), so `/up` routes to `trails/health#show` as
  `trails_health_check`, where Rails routes `rails/health#show` as
  `rails_health_check`. Both answer 200 once the app has booted.
- **Connections.** Both apps declare `primary`, `hub` and `stats` in their
  database configuration and connect `Hub` and `Stats` with `connects_to`.
  Rails calls it in the class body. trails' `connectsTo` is async, because it
  loads the adapter's module, so the models `await` it right after the class
  body (`app/models/hub.ts`). trails decided to keep it async
  (`connects-to-is-synchronous-and-callable-from-a-class-body`, closed).
- **View directories and partial names.** trails spells a controller's view
  directory in kebab-case (`rfc-pages/`, trails#8670) and allows hyphens in
  partial names (`shared/_status-badge`). Rails requires a partial name to be a
  Ruby identifier, so it uses `rfc_pages/` and `shared/_status_badge`.
- **Helpers in views.** `.tse` templates cannot import, and `app/helpers` did
  not reach views in the vendored trails. So the TypeScript controllers render
  markdown and pass it in, and `_status-state` repeats `statusWord`. The ERB
  templates call helpers directly.
- **Locals and instance variables.** trails renders with explicit `locals`;
  the Rails controllers set instance variables, as Rails apps do.
- **Flat repo-tab controllers.** trails needs `RepoIssuesController` flat,
  because `controllerPath()` comes from the class name, which carries no
  module, so a namespaced controller routes under one name and looks up views
  under another. Rails would naturally use `Repos::IssuesController` with a
  `module:` scope. The Rails app keeps them flat so the two route tables
  correspond line for line.
- **`:owner` in routes.** trails writes `this.get("/:owner")` because a bare
  `":owner"` is read as a Symbol (trails#8875). Rails writes `get ":owner"`.
- **Assets.** trails serves through `@blazetrails/vite-trails`, the port of
  `vite_rails`: `config/vite.json`, `viteStylesheetTag`/`viteAssetPath`, and
  stamped files under `public/vite` (`public/vite-dev` and `public/vite-test`
  built on demand). Rails uses Propshaft, which fingerprints in every
  environment, plus an import map so the shared ES modules' relative imports
  (`./fleet-format.js`) resolve to fingerprinted files. The JS, CSS and
  vendored ringo files are the same bytes: `app/javascript/*.js`,
  `app/assets/stylesheets/application.css` and `vendor/ringo/*` are symlinks
  into the TypeScript app.

## JavaScript and Ruby differ (bridged on purpose)

- **Sort stability.** `Array#sort` is stable and Ruby's `sort` is not. Every
  port of a JS comparator sort goes through `StableSort.sort`. Without it the
  ready queue reorders ties and `pnpm gate` would fail. The exception is a
  sort by `localeCompare` over every story (`Story.ranking_index_over`,
  `Backlog.order`): `LocaleCompare.sort` builds each id's key once instead of
  per comparison (the comparator made Rails `/backlog` take 5 s), and keeps
  input order on a tie `compare` cannot break, so it is as stable.
- **Collation.** `String#localeCompare` is ICU collation, and `String#<=>` is
  byte order. They disagree on punctuation (`a_b` < `a-b`) and case (`a` <
  `B` < `b`). `LocaleCompare.compare` reproduces ICU's order for ASCII and for
  accented Latin letters, and `test/models/rules_test.rb` pins it against
  Node's output. Code that compares bytes in the TypeScript app (`<`, which is
  ringo's Go order) stays `<=>` here.
- **Number printing.** JavaScript prints `50`, and Ruby prints `50.0`.
  `js_num` (views) and `ParityJson.js_number` (JSON) print a whole float as an
  integer.
- **Truthiness.** `0` and `""` are falsy in JavaScript and truthy in Ruby. A
  `.tse` `if (row.estLoc)` becomes `if row.est_loc.to_i != 0`, and a string
  test becomes `.present?`.
- **Rounding.** `Math.round` rounds half toward +Infinity, and Ruby's `round`
  rounds half away from zero. `RfcProgress.js_round`.
- **Node's error text.** A missing document's message is Node's (`ENOENT: no
  such file or directory, open '…'`). `Document.node_style_message` spells
  Ruby's `Errno::ENOENT` the same way.

### language: Ruby's core `Refinement` holds the model's name

Ruby 3.1 defines `::Refinement` (the class of a `refine` block), so the Rails
app cannot define the trails app's `Refinement` model at the top level. It is
`RfcRefinement`, on the same `refinements` table, and answers
`polymorphic_name` as `"Refinement"` so `active_storage_attachments.record_type`
is the same from both apps; `config/initializers/refinement_record_type.rb`
resolves that name back to `RfcRefinement` for Active Storage's records.

## Environment

- **Gem versions** match what trails vendors (`trails/vendor/<gem>/v*`): rails
  8.0.2, rack 3.1.14, minitest 5.27.0, rack-session 2.1.0, rack-test 2.2.0,
  i18n 1.14.8, rails-dom-testing 2.2.0, pg 1.5.9, bcrypt 3.1.20, msgpack 1.8.0.
  pg 1.5.9 builds from source, so it needs libpq headers (`libpq-dev`).
  `json` is held below 3, which dropped a keyword Active Support 8.0.2 passes.

### language: twin-diff body differences left on purpose (trailmap#84 report)

Each of these is ranked by twin-diff and is the same behaviour spelled the way
each language spells it; the rest of that report's list was converged.

- `Story.record_spawn`: Ruby takes `branch:`/`pane:`/`rfc:` keywords, the
  TypeScript one options object. Both write the same `detail` JSON and the
  same columns.
- `Story.find_all_or_raise` / `findAllOrThrow`: both collect EVERY missing id
  into one `VerbExit` (`ids - found` against a `Set` filter); only the name
  differs, `raise` being Ruby's verb and `throw` JavaScript's.
- `ReadModelsController#index`: `RfcJson.serialize_all` / `StoryJson.serialize_all`
  are a module per serializer; the TypeScript serializers are free functions
  (`serializeRfcs`, `serializeStories`) in one module. Same JSON.
- `views/home/index`: the empty-hub note names each app's own seed command,
  `bin/rails db:seed` and `pnpm db:seed`.
- `lib/ringo_core.rb`: ringo's `core.wasm` runs under the `wasmtime` gem, where
  `lib/ringo-core.ts` answers WASI's sixteen imports itself. Same module, same
  bytes in and out; only the host differs.
- `RfcStatus.git` / `rfc-status.ts`'s `git`: Ruby's `Open3.capture2e` takes
  an argv, so git's arguments go straight to it; ruby-compat's takes only a
  command line, so the TypeScript one passes each argument as a shell
  variable and quotes the reference. Same git commands.
- `RfcPagesController#move`: `status` is the action's name in ringo's route
  and here it is `move` on both sides; in trails an action called `status`
  shadows the controller's own response-status reader.
- `RfcPagesController#move` / `#ready_drafts`: a CLI refusal (`VerbExit` exit 1)
  answers 422 on both sides, where ringo answers 500 with the CLI's stderr
  (btwebooks `webhook/rfcs.go:1217`, `:1311`). It follows
  `MutationsController`'s mapping (exit 1 → 422, otherwise 409): a refusal is
  an answer, not a server error. The 409s for an unoffered move and for no
  drafts are ringo's (`rfcs.go:1208`, `:1305`).

## `StoryPagesController#renderPage` passes `action` as a `string`

- **trails**: the literal resolves the app's last `render` site, and
  `trails-tsc-views` then types every view fed by instance assigns as `never`.
  Story `tsc-views-strict-mode-misses-instance-assigns`. Rails has no such step.

## Solid Queue runs on both sides; the stats sync is trails-only

Both apps run Solid Queue against one queue database, and `TandemProbeJob`
crosses in each direction (`test/jobs/tandem-probe-job.test.ts`,
`rails/test/jobs/tandem_probe_job_test.rb`).

`StatsSyncJob`, the writer models in `app/models/stats-sync` and the `statsSync`
database exist on the trails side only.

The Rails test environment builds its stats database from that same schema:
`db/stats_schema.rb` reads `../db/statsSync_schema.ts`, the dump of
`db/stats-sync-migrate`, and evaluates it as `ActiveRecord::Schema`. It is a
loader, not a dump, so the test environment sets
`dump_schema_after_migration = false`. A decision on purpose: the schema has
one owner, and a column added there reaches both suites with no edit here.

## `PushTestsController#deliver` waits a `delay` out inside the request, in both apps

A decision, not a gap. The Rails way to send something later is a job,
`PushJob.set(wait: delay.seconds).perform_later(...)`, and neither app does
that here: the trails action awaits a timer and the Rails action calls `sleep`.
A PR preview runs with its worker scaled to 0 (`scripts/preview.sh`), on
purpose (docs/deploy.md, "What a preview may touch"), so a job would never
run there, and a preview is where this page is used. A job also
could not tell the page what the push service answered.

The cost differs between the two. The trails action holds no thread while it
waits. The Rails action holds one of Puma's threads for the delay (10 seconds
at most) plus the push (5 to connect and 5 to read at most), so a signed-in
person can occupy the Rails app's threads for that long by asking for several
delayed pushes at once. The page is a test tool behind the app's sign-in, and
that was judged acceptable for it. Anything that pushes for real belongs in a
job.

## `/releases` is trails-only

`ReleasesController` (`/releases`, `/releases/:version`) has no Rails twin. It
is an operator's page: it reads npm and ringo, and its one write starts a trails
release on ringo through the fleet control relay. Neither of those is part of
the task domain the twin exists to compare, and a second "New release" button
would be a second way to publish every `@blazetrails/*` package. A decision on
purpose, the operator's, for trailmap#260.

What differs between the twins because of it:

- `config/fleet.ts` `FLEET_CONTROLS` allows `release/start`, `release/tag` and `release/resume`;
  `rails/lib/fleet.rb` `CONTROLS` does not, since no Rails page has the buttons.
- The trails layout's nav has a "Releases" link; `application.html.erb` does not.
- "Notify me" is on the trails page only. What is behind it is in both apps:
  `PushSubscription`, `/releases/subscription`, `POST /releases/events` and
  `ReleasePushJob`. The two apps share the hub but not a VAPID pair, and a
  subscription can be pushed to only with the key it was made with, so each app
  reads only its own (`signed_by`). `/push-test` warns that Unsubscribe turns
  "Notify me" off on the trails page only, too: the twin is another origin.
- Both reserve `releases` as an owner name (`config/owner-names.ts`,
  `Owner::RESERVED_NAMES`), so the URL space stays the same in both.

## The package page's parity config is trails-only

`/packages/:name` shows the package's `parity.config.ts`, which the trails app
imports from the local trails checkout (`TRAILS_DIR`, else `trails/` beside the
tasks checkout; `lib/package-parity-config.ts`). The file is TypeScript
and is only usable by running it. Node runs it with its types stripped; the
Rails image has no Node. So the Rails page says it does not read the file, and
the two pages differ in that one section, for trails' packages only: for
another repository's both link the file on GitHub. If trails publishes the config as
JSON (in `package-summary.json`, or a `parity.config.json` beside each `.ts`),
the Rails side can read that, and this entry goes away.

## The action log wraps callbacks, not process_action

`/log`'s rows are written around every state-changing page request. The Rails
twin does it in `ActionLog#process_action`, included into
`ApplicationController`: that sits outside `ActionController::Rescue`, so a
`rescue_from` handler's answer (`RfcSessionsController`'s 409 for a ringo
refusal) is the status logged, not the exception it rescued.

The trails app cannot override `processAction` the same way. Rails keeps an
override `private`, so `action_methods` never lists it. trails has no private,
and `actionMethods()` re-adds a class's own public methods, so the override
becomes a routable action (`test/controllers/action-methods.test.ts` fails).
The trails side uses a `prepend_around_action`
(`app/controllers/concerns/action-log.ts`) instead. Prepended, it wraps every
other callback, so a refused CSRF token (`protect_from_forgery`, a
before_action) is logged with its 422 in both apps. Both map an unrescued
exception through `ExceptionWrapper`.

What differs: a trails page controller that answers through `rescueFrom` would
log the exception's status, not the handler's. No trails page controller does
today (`rescueFrom` appears only on the loopback API, which is not logged), so
the rows are the same. A trails story:
`0291-actionpack/override-of-process-action-is-listed-as-an-action`.
When it lands, the trails side moves to `processAction` and this entry goes away.

## The tasks CLI routes and `TasksSyncJob` are trails-only

`POST /stories`, `POST /tasks-sync` and `TasksSyncJob` run the tasks CLI
(a Node program) against the one writable tasks checkout. They are ringo's
operations moving host, not task-domain logic: no page or read verb depends on
them, and running them from both apps would only run the same CLI twice
against the same checkout. As with `StatsSyncJob`, one side owns them.

So `ApplicationJob.isFailureMailed` is trails-only too: `TasksSyncJob` is the
one job that turns it off, and its failures go to Bugsink alone. Rails'
`ApplicationJob` mails every job that fails for good.

`GET /stories/:id/body` and the cross-process checkout lock are in both apps.
`RfcStatus.with_checkout_lock` takes the same `flock(2)` that
`app/models/checkout-lock.ts` takes, so a Rails page's RFC move and a trails
CLI run wait on each other.

## The whole-table snapshot is kept in trails only

`app/models/snapshot.ts` keeps what a page builds from a whole table (the
ranking rows, `/index.json`, `/events.json`, `/packages`' figures) until SQLite
says its file changed. Building the ranking rows costs trails about 0.7 s of CPU
over 20,000 stories, nearly all of it `pluck` casting each value, and one web
process answers every page. This app reads the tables on every request: same
answers, and nothing to invalidate. `/up/deep` reads the tables on every call in
both apps. `Story.touchingPackage` returns the kept rows, where this app's
`touching_package` loads records and so drops a story whose status moved between
its two reads. The last row of `scripts/bench-story-reads.ts` times the queue
with nothing kept; when that is fast, the snapshot can go.

## Only trails flushes Sentry when a worker exits

`config/initializers/error-reporting.ts` registers a `SolidQueue.onWorkerExit`
hook that flushes Sentry; `config/initializers/sentry.rb` needs none.
sentry-ruby 7.3.0 closes its client, which sends what is pending, from
`at_exit` (`lib/sentry-ruby.rb:296`), and a solid_queue 1.1.3 worker that stops
on SIGTERM runs it. The trails worker ends in `process.exit`, which drops an
event still being sent. solid_queue 1.7.2 forks end in `exit!(0)`, which skips
`at_exit`, so bumping the gem to it brings the hook to Rails too.

## Only trails refuses to serve without its databases

`config/initializers/tasks-database.ts` and `hub-database.ts` stop a production
server that has no `TASKS_DATABASE` or `HUB_DATABASE_URL`. This app boots, answers
`/up`, and raises on the first query. `/up/ready` goes red for a missing
`TASKS_DATABASE`, but a missing hub shows there only as a green check marked
`skipped`.
`scripts/smoke-twin-image.sh` depends on that: it boots the built image with no
database, to prove the image itself, and checks how `/rfcs` is logged, a 500 there.
To add the guards here, give that smoke both databases first.
