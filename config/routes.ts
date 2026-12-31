import { Trails } from "@blazetrails/trailties";
import { AUDIT_SEGMENT } from "./audit-files.ts";
import { LOGIN_FORMAT, RESERVED_OWNER_NAMES } from "./owner-names.ts";

// Re-exported so `test/routes.test.ts` and anything reading the route table
// can reach them from here, where they are used.
export { LOGIN_FORMAT, RESERVED_OWNER_NAMES };

/**
 * `:owner` — one path segment that is login-shaped and is not a reserved page.
 *
 * No `^` or `$`: a segment constraint is matched against the segment itself,
 * and an anchored pattern is rejected, as it is in Rails.
 *
 * The reserved-name half is belt AND braces: `Owner` also refuses to save one
 * (an exclusion validation), because a constraint only stops such an owner
 * being REACHED, not being created — and an owner nothing can route to is
 * worse than a refused one.
 */
export const OWNER_SEGMENT = new RegExp(
  `(?!(?:${RESERVED_OWNER_NAMES.join("|")})$)${LOGIN_FORMAT.source}`,
);

/** `:repo` — a repository name, as `Repository` validates it. */
export const REPO_SEGMENT = /[A-Za-z0-9][A-Za-z0-9._-]*/;

// `config/routes.rb`, as Rails writes it and as `trails new` generates it:
//
//     Rails.application.routes.draw do
//       root "home#index"
//       get "up" => "rails/health#show", as: :rails_health_check
//     end
//
// The file draws when it is loaded, and it exports nothing. The framework
// imports it at boot, after the application is registered. The suite and the
// page gates do the same two imports themselves (`config/application`, then
// this file) and read `Trails.application.routes()`, so there is one table and
// nobody draws it a second way — see test/support/controller-test-case.ts.
Trails.application!.routes().draw(function () {
  this.root("home#index");
  // The framework's health controller: 200 if the app booted, otherwise 500.
  this.get("up", { to: "trails/health#show", as: "trails_health_check" });

  // Signing in (config/initializers/devise.ts). `User` has no password, so
  // Devise draws only the OmniAuth callback, and the two session routes are
  // drawn by hand, as its wiki does for an OmniAuth-only app.
  this.deviseFor("users", { controllers: { omniauthCallbacks: "users/omniauth_callbacks" } });
  this.deviseScope("user", () => {
    this.get("users/sign-in", { to: "devise/sessions#new", as: "new_user_session" });
    this.delete("users/sign-out", { to: "devise/sessions#destroy", as: "destroy_user_session" });
  });

  // The two probes beside `/up`, which stays the only one a supervisor polls.
  // `ready` opens the database and the tasks checkout; `deep` computes a ready
  // queue. Both are loopback-only (ProbesController).
  this.get("up/ready", { to: "probes#ready", as: "up_ready" });
  this.get("up/deep", { to: "probes#deep", as: "up_deep" });

  // The fleet dashboard, ported from ringo's `/`. It is NOT trailmap's root:
  // ringo keeps serving `/` until this is verified against the live fleet, and
  // moving trailmap's own landing page out from under `/` before then would
  // change two things in one step.
  this.get("dashboard", { to: "dashboard#index", as: "dashboard" });
  // Send a test email, or enqueue a job that fails to exercise the failure
  // mail ApplicationJob sends (MailTestsController).
  this.get("mail-test", { to: "mail_tests#show", as: "mail_test" });
  this.post("mail-test", { to: "mail_tests#deliver" });
  this.post("mail-test/failing-job", { to: "mail_tests#enqueue", as: "mail_test_failing_job" });
  // Subscribe this browser to web push and send it a notification
  // (PushTestsController). The page keeps the subscription; the POST carries it.
  this.get("push-test", { to: "push_tests#show", as: "push_test" });
  this.post("push-test", { to: "push_tests#deliver" });
  this.get("fleet/socket", { to: "fleet#socket", as: "fleet_socket" });
  this.post("fleet/control/*path", { to: "fleet#control" });

  // Who is reviewing each open PR, relayed from ringo: the reviewer half of
  // every PR row's pane mini-table, which the event envelope does not carry.
  this.get("fleet/reviewers", { to: "fleet#reviewers", as: "fleet_reviewers" });
  // Usage, relayed questions and drain progress: ringo answers these outside
  // the stream too. `:name` is a key of `FLEET_READS`, not a ringo path.
  this.get("fleet/read/:name", { to: "fleet#read", as: "fleet_read" });
  // RFC 0232's two reads of trailmap's own data: a session's stories, from
  // the tasks database, and its log, from the session archive.
  this.get("fleet/stories", { to: "fleet#stories", as: "fleet_stories" });
  this.get("fleet/transcript", { to: "sessions#steps", as: "fleet_transcript" });

  // One agent's tmux pane, live and read-only: the page, and the relay it
  // polls for ringo's capture of the screen. `:id` is the pane id without its
  // `%` (`%42` is `/panes/42`), which both actions check as digits.
  this.get("panes/:id", { to: "panes#show", as: "pane" });
  this.get("fleet/pane/:id/screen", { to: "fleet#screen", as: "fleet_pane_screen" });
  // A line of text typed into that pane, then Enter: ringo's `/pane/<n>/send`.
  this.post("fleet/pane/:id/send", { to: "fleet#message", as: "fleet_pane_send" });
  // Named keys pressed in that pane (Enter, arrows, Esc): ringo's `/pane/<n>/keys`.
  this.post("fleet/pane/:id/keys", { to: "fleet#keys", as: "fleet_pane_keys" });

  // The deploy history and one run's log, relayed read-only from ringo, which
  // keeps both on its own disk (DeploysController). ringo's spelling of the
  // log URL, `?id=`, is kept so a link copied from either page works on both.
  this.get("deploys", { to: "deploys#index", as: "deploys" });
  this.get("deploys/log", { to: "deploys#log", as: "deploys_log" });
  this.get("deploys/screen", { to: "deploys#screen", as: "deploys_screen" });

  // Every trails release, and one release's run on ringo (ReleasesController).
  // A run is started through `fleet/control/release/start`.
  this.get("releases", { to: "releases#index", as: "releases" });
  this.get("releases/plan", { to: "releases#plan", as: "releases_plan" });
  this.get("releases/log", { to: "releases#log", as: "releases_log" });
  this.get("releases/screen", { to: "releases#screen", as: "releases_screen" });
  // "Notify me" on /releases: this browser's stored push subscription.
  this.get("releases/subscription", { to: "release_subscriptions#show", as: "release_subscription" });
  this.post("releases/subscription", { to: "release_subscriptions#create" });
  this.delete("releases/subscription", { to: "release_subscriptions#destroy" });
  this.get("releases/:version", { to: "releases#show", constraints: { version: /[0-9A-Za-z.-]+/ }, as: "release" });

  // The session archive, relayed read-only from ringo (SessionsController):
  // the index, one PR's archives at ringo's own path, and ringo's JSON.
  // Every action taken through the pages, newest first (ActionLog, LogsController).
  this.get("log", { to: "logs#index", as: "log" });
  this.get("sessions", { to: "sessions#index", as: "sessions" });
  // One archive file: raw, a transcript's page, a pane log's scrollback. The
  // path is ringo's `?p=`, checked by `archivePathProblem` before ringo is asked.
  this.get("sessions/file", { to: "sessions#file", as: "sessions_file" });
  this.get("sessions/transcript", { to: "sessions#transcript", as: "sessions_transcript" });
  this.get("sessions/pane", { to: "sessions#pane", as: "sessions_pane" });
  this.get("sessions/:owner/:repo/:pr", { to: "sessions#show", constraints: { pr: /\d+/ }, as: "session" });
  this.get("api/sessions", { to: "sessions#api", as: "api_sessions" });

  // The list pages. Plural, and they come BEFORE the singular show routes only
  // by convention — the patterns cannot collide. The status/filter tab is a
  // query parameter rather than a path segment (`/rfcs?status=draft`) because
  // it selects a slice of one list, not a different resource, and ringo's
  // deep-link (`/tasks/done`) is the only path form it ever had.
  this.get("rfcs", { to: "rfc_pages#index", as: "rfcs" });
  this.get("backlog", { to: "story_pages#index", as: "backlog" });
  // Search over every story and RFC: one ranked list, paged like the backlog.
  this.get("search", { to: "searches#show", as: "search" });

  // The show pages. Singular paths, matching the URLs ringo already serves and
  // the ones the wiki-link renderer emits (`/story/<id>`) — a link that lives
  // in a story body has to keep working when trailmap takes these over. They
  // are distinct from the plural `stories/:id` JSON route below, which is the
  // loopback-only read verb and not a page.
  this.get("rfc/:id", { to: "rfc_pages#show", as: "rfc" });
  this.get("rfc/:id/stories", { to: "rfc_pages#storyList", as: "rfc_stories" });
  this.get("rfc/:id/refinements", { to: "rfc_pages#refinements", as: "rfc_refinements" });
  // The Session tab: a standing discussion with an agent about this RFC. The
  // page, then what its script reads and posts (RfcSessionsController), and
  // the refine and sunset runs ringo has in flight for the RFC. The action is
  // `discussion` because `session` is the controller's own session store.
  this.get("rfc/:id/session", { to: "rfc_pages#discussion", as: "rfc_session" });
  this.get("rfc/:id/session/state", { to: "rfc_sessions#show", as: "rfc_session_state" });
  this.post("rfc/:id/session/messages", { to: "rfc_sessions#create", as: "rfc_session_messages" });
  this.get("rfc/:id/spawns", { to: "rfc_sessions#spawns", as: "rfc_spawns" });
  // The lifecycle buttons on that page. Page POSTs, not loopback API verbs:
  // the page is their caller, and a refusal renders on it.
  this.post("rfc/:id/status", { to: "rfc_pages#move", as: "rfc_status" });
  this.post("rfc/:id/priority", { to: "rfc_pages#priority", as: "rfc_priority" });
  this.post("rfc/:id/ready-drafts", { to: "rfc_pages#readyDrafts", as: "rfc_ready_drafts" });
  this.get("story/:id", { to: "story_pages#show", as: "story" });
  this.post("story/:id/ready", { to: "story_pages#markReady", as: "story_ready" });
  this.post("story/:id/draft", { to: "story_pages#backToDraft", as: "story_draft" });
  this.post("story/:id/top", { to: "story_pages#topQueue", as: "story_top" });
  this.post("story/:id/block", { to: "story_pages#blockStory", as: "story_block" });
  this.post("story/:id/close", { to: "story_pages#closeStory", as: "story_close" });
  this.post("story/:id/release", { to: "story_pages#releaseClaim", as: "story_release" });

  // The parity graphs, ported from ringo's `/graphs/parity`. Two routes, not
  // one with content negotiation: the page is a static document and the data
  // is parameterised, so they are not two representations of one resource.
  // `parity_graphs` is the controller PATH the autoloader keys
  // `parity-graphs-controller.ts` by, as `read_models` is below — a camelCase
  // spelling here is a 404 at dispatch. The data route comes FIRST only for
  // readability; the patterns cannot collide.
  this.get("graphs/parity/data", { to: "parity_graphs#data", as: "parity_graph_data" });
  this.get("graphs/parity", { to: "parity_graphs#show", as: "parity_graph" });

  // The package index (RFC 0222): every package in the latest `package_meta`
  // commit, grouped by Rails counterpart.
  this.get("packages", { to: "packages#index", as: "packages" });
  this.get("packages/:name", { to: "packages#show", as: "package" });
  this.get("packages/:name/deviations", { to: "packages#deviations", as: "package_deviations" });
  this.get("packages/:name/files", { to: "packages#files", as: "package_files" });
  this.get("packages/:name/work", { to: "packages#work", as: "package_work" });

  // The audits, ported from ringo's `/audits`. A resource: `index` is the
  // list, `show` an audit's page, and the member `raw` the file on its own,
  // sandboxed. `:id` is the filename, constrained by ringo's `auditFileRe`
  // (config/audit-files.ts), so a traversal, a dotfile or any other bad name
  // matches no route and is a 404 before a controller runs. `format: false`
  // because the extension is part of the id: `a.md` is the audit `a.md`, not
  // the audit `a` as markdown.
  this.resources(
    "audits",
    { only: ["index", "show"], constraints: { id: AUDIT_SEGMENT }, format: false },
    () => {
      this.get("raw", { on: "member" });
    },
  );
  // ringo's viewer URL, kept as a redirect to `raw` under the same constraint.
  this.get("audits/view/:file", {
    to: this.redirect((params) => `/audits/${encodeURIComponent(String(params.file))}/raw`),
    constraints: { file: AUDIT_SEGMENT },
    format: false,
    as: "audit_view",
  });

  // ─────────────────────────── the JSON API ───────────────────────────
  //
  // Loopback-only (ApiController), for the CLI and ringo's Go process. The
  // format is fixed here, as Rails' `scope defaults: { format: :json }` does,
  // because ringo's client sends no `Accept` and `request.format` would answer
  // html for it. Every action renders JSON, so a browser's `text/html` gets
  // JSON too: no browser is this API's audience.
  this.defaults({ format: "json" }, () => {
    // The read verbs, one route per CLI verb. The named collection routes come
    // BEFORE `stories/:id` because recognition takes the first match, and
    // `/stories/ready` is a perfectly good story id as far as the pattern is
    // concerned.
    this.get("stories/ready", { to: "stories#ready" });
    this.get("stories/next-bundle", { to: "stories#nextBundle" });
    this.get("stories/touching", { to: "stories#touching" });
    this.get("stories", { to: "stories#index" });
    this.get("stories/:id", { to: "stories#show" });
    this.get("stories/:id/body", { to: "stories#body" });
    // `tasks new`, run as the CLI (StoriesController#create).
    this.post("stories", { to: "stories#create" });
    // Queue a `tasks ingest` (TasksSyncsController), behind TRAILMAP_TASKS_SYNC.
    this.post("tasks-sync", { to: "tasks_syncs#create" });

    // The read-models ringo consumes whole, replacing the `index.json` and
    // `events.json` it used to unmarshal from disk.
    // `read_models` is the controller PATH the autoloader keys
    // `read-models-controller.ts` by (Rails' `underscore`), not a camelCase
    // identifier — recognition looks the route's controller string up in that
    // table verbatim, so a camelCase spelling here is a 404 at dispatch.
    this.get("index", { to: "read_models#index" });
    this.get("events", { to: "read_models#events" });

    // The mutation verbs. POST, one route per CLI verb, path segment spelled the
    // way the CLI spells it — `stories/status-set`, not a REST-shaped update —
    // so a caller reading the CLI's usage can find the endpoint, and so a verb
    // that is not a field write (`record-spawn`, `claim`) is not dressed up as
    // one. Ids travel in the JSON body, never in the path, because every batch
    // verb takes a list.
    // A refine agent's report, stored for the RFC page's Refinements tab.
    // ringo's release runner: a release needs its operator.
    this.post("releases/events", { to: "release_events#create" });
    this.post("rfc-refines", { to: "rfc_refines#create" });
    this.get("rfc-refines", { to: "rfc_refines#index" });
    // An audit agent's report. Its own controller: AuditsController serves the
    // pages, and this one is loopback-only like the rest of the API.
    this.post("audits", { to: "audit_reports#create" });
    // The list, for ringo. Not `GET /audits`: that is the page, drawn above.
    this.get("audit-reports", { to: "audit_reports#index" });
    this.post("stories/claim", { to: "mutations#claim" });
    this.post("stories/release", { to: "mutations#release" });
    this.post("stories/in-progress", { to: "mutations#inProgress" });
    this.post("stories/done", { to: "mutations#done" });
    this.post("stories/record-spawn", { to: "mutations#recordSpawn" });
    this.post("stories/block", { to: "mutations#block" });
    this.post("stories/close", { to: "mutations#close" });
    this.post("stories/status-set", { to: "mutations#statusSet" });
    this.post("stories/priority", { to: "mutations#priority" });
  });

  // ──────────────────── the GitHub-shaped hierarchy ────────────────────
  //
  // `/:owner`, `/:owner/:repo` and the eight tabs under a repo, served from
  // the `hub` database's models (app/models/hub.ts). Deliberately not a shape
  // ringo has: ringo's pages keep serving, and nothing above this comment
  // changed.
  //
  // DRAWN LAST, and that is load-bearing — recognition takes the first match,
  // so every route above wins over `/:owner`. See RESERVED_OWNER_NAMES for the
  // other half of the collision.
  //
  // The nested blocks are arrows, which take `this` lexically from the
  // enclosing `function ()`. Since trails#8766
  // (`scope-and-constraints-call-their-block-unbound`, done) `scope` and
  // `constraints` also bind a nested block to the mapper, as Rails'
  // `instance_eval` keeps `self`, so a nested `function ()` would work too.
  this.constraints({ owner: OWNER_SEGMENT, repo: REPO_SEGMENT }, () => {
    // Spelled with the leading slash: trails writes a Ruby Symbol as a string
    // with its colon (trails CLAUDE.md, "A Ruby Symbol is a JS string"), so a
    // bare ":owner" is `get :owner`, the static path /owner (trails#8875).
    this.get("/:owner", { to: "owners#show", as: "owner" });

    // The eight tabs. `scope` carries the shared `:owner/:repo` prefix and the
    // `repo_` route-helper names; the controllers are flat, named
    // `repo_<tab>`, and the reason is not style:
    //
    // `scope(..., { module: "repos" })` with the controllers in
    // `app/controllers/repos/` DOES dispatch — the autoloader keys a nested
    // file by its directory, so `repos/issues` resolves (finisher.ts,
    // `collectControllers`). But `controllerPath()` and therefore `_prefixes()`
    // are derived from the CLASS NAME, which in TypeScript carries no module,
    // so the same controller looks its views up under `issues/` while routing
    // as `repos/issues`. The two spellings disagree, and the only ways to
    // reconcile them are a `localPrefixes` or `controllerPath` override — both
    // of which this codebase forbids (test/views/view-directory-names.test.ts).
    // Flat `RepoIssuesController` has one spelling for both. The divergence is
    // a trails story, not something to paper over here.
    this.scope(":owner/:repo", { as: "repo" }, () => {
      // The code tab IS the repository page, as `/owner/repo` is on GitHub.
      this.get("", { to: "repo_code#show", as: "code" });
      this.resources("issues", { only: ["index", "show"], controller: "repo_issues" });
      this.resources("pulls", { only: ["index", "show"], controller: "repo_pulls" });
      this.resources("projects", { only: ["index", "show"], controller: "repo_projects" });
      this.get("actions", { to: "repo_actions#index", as: "actions" });
      this.get("wiki", { to: "repo_wiki#index", as: "wiki" });
      // `pulse`, not `insights`: GitHub's Insights tab lands on /pulse.
      this.get("pulse", { to: "repo_insights#show", as: "pulse" });
      this.get("settings", { to: "repo_settings#show", as: "settings" });
      this.patch("settings", { to: "repo_settings#update", as: "update_settings" });
    });
  });
});
