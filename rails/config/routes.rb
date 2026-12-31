# The same route table as ../config/routes.ts, which has the reasoning for
# each line. Two spellings differ, both because Rails and trails differ
# (DEVIATIONS.md): controller paths are snake_case here, and the eight repo
# tabs keep flat `repo_*` controllers only to match the TypeScript app.
Rails.application.routes.draw do
  # `:owner` — one login-shaped segment that is not a reserved page.
  owner_segment = /(?!(?:#{Owner::RESERVED_NAMES.join('|')})\z)#{Owner::LOGIN_FORMAT.source}/
  # `:repo` — a repository name, as Repository validates it.
  repo_segment = /[A-Za-z0-9][A-Za-z0-9._-]*/

  root "home#index"
  get "up" => "rails/health#show", as: :rails_health_check

  # Signing in (config/initializers/devise.rb). `User` has no password, so
  # Devise draws only the OmniAuth callback, and the two session routes are
  # drawn by hand, as its wiki does for an OmniAuth-only app.
  devise_for :users, controllers: { omniauth_callbacks: "users/omniauth_callbacks" }
  devise_scope :user do
    get "users/sign-in", to: "devise/sessions#new", as: :new_user_session
    delete "users/sign-out", to: "devise/sessions#destroy", as: :destroy_user_session
  end

  get "up/ready", to: "probes#ready", as: :up_ready
  get "up/deep", to: "probes#deep", as: :up_deep

  get "dashboard", to: "dashboard#index", as: :dashboard
  # Send a test email, or enqueue a job that fails to exercise the failure
  # mail ApplicationJob sends (MailTestsController).
  get "mail-test", to: "mail_tests#show", as: :mail_test
  post "mail-test", to: "mail_tests#deliver"
  post "mail-test/failing-job", to: "mail_tests#enqueue", as: :mail_test_failing_job
  # Subscribe this browser to web push and send it a notification
  # (PushTestsController). The page keeps the subscription; the POST carries it.
  get "push-test", to: "push_tests#show", as: :push_test
  post "push-test", to: "push_tests#deliver"
  get "fleet/socket", to: "fleet#socket", as: :fleet_socket
  post "fleet/control/*path", to: "fleet#control", format: false
  get "fleet/reviewers", to: "fleet#reviewers", as: :fleet_reviewers
  get "fleet/read/:name", to: "fleet#read", as: :fleet_read
  # RFC 0232's two reads of trailmap's own data: a session's stories, from
  # the tasks database, and its log, from the session archive.
  get "fleet/stories", to: "fleet#stories", as: :fleet_stories
  get "fleet/transcript", to: "sessions#steps", as: :fleet_transcript

  get "panes/:id", to: "panes#show", as: :pane
  get "fleet/pane/:id/screen", to: "fleet#screen", as: :fleet_pane_screen
  post "fleet/pane/:id/send", to: "fleet#message", as: :fleet_pane_send
  post "fleet/pane/:id/keys", to: "fleet#keys", as: :fleet_pane_keys

  get "deploys", to: "deploys#index", as: :deploys
  get "deploys/log", to: "deploys#log", as: :deploys_log
  get "deploys/screen", to: "deploys#screen", as: :deploys_screen

  # The stored push subscriptions behind the trails app's /releases, which has
  # no page here (DEVIATIONS.md).
  get "releases/subscription", to: "release_subscriptions#show", as: :release_subscription
  post "releases/subscription", to: "release_subscriptions#create"
  delete "releases/subscription", to: "release_subscriptions#destroy"

  get "log", to: "logs#index", as: :log
  get "sessions", to: "sessions#index", as: :sessions
  get "sessions/file", to: "sessions#file", as: :sessions_file
  get "sessions/transcript", to: "sessions#transcript", as: :sessions_transcript
  get "sessions/pane", to: "sessions#pane", as: :sessions_pane
  get "sessions/:owner/:repo/:pr", to: "sessions#show", constraints: { pr: /\d+/ }, as: :session
  get "api/sessions", to: "sessions#api", as: :api_sessions

  get "rfcs", to: "rfc_pages#index", as: :rfcs
  get "backlog", to: "story_pages#index", as: :backlog
  get "search", to: "searches#show", as: :search

  get "rfc/:id", to: "rfc_pages#show", format: false, as: :rfc
  get "rfc/:id/stories", to: "rfc_pages#story_list", format: false, as: :rfc_stories
  get "rfc/:id/refinements", to: "rfc_pages#refinements", format: false, as: :rfc_refinements
  # The Session tab: the page, what its script reads and posts, and the
  # refine and sunset runs ringo has in flight for the RFC.
  get "rfc/:id/session", to: "rfc_pages#discussion", format: false, as: :rfc_session
  get "rfc/:id/session/state", to: "rfc_sessions#show", format: false, as: :rfc_session_state
  post "rfc/:id/session/messages", to: "rfc_sessions#create", format: false, as: :rfc_session_messages
  get "rfc/:id/spawns", to: "rfc_sessions#spawns", format: false, as: :rfc_spawns
  post "rfc/:id/status", to: "rfc_pages#move", format: false, as: :rfc_status
  post "rfc/:id/priority", to: "rfc_pages#priority", format: false, as: :rfc_priority
  post "rfc/:id/ready-drafts", to: "rfc_pages#ready_drafts", format: false, as: :rfc_ready_drafts
  get "story/:id", to: "story_pages#show", format: false, as: :story
  post "story/:id/ready", to: "story_pages#mark_ready", format: false, as: :story_ready
  post "story/:id/draft", to: "story_pages#back_to_draft", format: false, as: :story_draft
  post "story/:id/top", to: "story_pages#top_queue", format: false, as: :story_top
  post "story/:id/block", to: "story_pages#block_story", format: false, as: :story_block
  post "story/:id/close", to: "story_pages#close_story", format: false, as: :story_close
  post "story/:id/release", to: "story_pages#release_claim", format: false, as: :story_release

  # The loopback JSON API: its clients parse every answer as JSON.
  scope defaults: { format: :json } do
    # The named collection routes come BEFORE `stories/:id`.
    get "stories/ready", to: "stories#ready"
    get "stories/next-bundle", to: "stories#next_bundle"
    get "stories/touching", to: "stories#touching"
    get "stories", to: "stories#index"
    get "stories/:id", to: "stories#show", format: false
    get "stories/:id/body", to: "stories#body", format: false
  end

  get "graphs/parity/data", to: "parity_graphs#data", as: :parity_graph_data
  get "graphs/parity", to: "parity_graphs#show", as: :parity_graph
  get "packages", to: "packages#index", as: :packages
  get "packages/:name", to: "packages#show", as: :package
  get "packages/:name/deviations", to: "packages#deviations", as: :package_deviations
  get "packages/:name/files", to: "packages#files", as: :package_files
  get "packages/:name/work", to: "packages#work", as: :package_work

  resources :audits, only: %i[index show], constraints: { id: Audit::SEGMENT }, format: false do
    get :raw, on: :member
  end
  get "audits/view/:file", to: redirect { |params, _| "/audits/#{ERB::Util.url_encode(params[:file])}/raw" },
                           constraints: { file: Audit::SEGMENT }, format: false, as: :audit_view

  scope defaults: { format: :json } do
    get "index", to: "read_models#index"
    get "events", to: "read_models#events"

    # ringo's release runner: a release needs its operator.
    post "releases/events", to: "release_events#create"
    post "rfc-refines", to: "rfc_refines#create"
    get "rfc-refines", to: "rfc_refines#index"
    post "audits", to: "audit_reports#create"
    get "audit-reports", to: "audit_reports#index"
    post "stories/claim", to: "mutations#claim"
    post "stories/release", to: "mutations#release"
    post "stories/in-progress", to: "mutations#in_progress"
    post "stories/done", to: "mutations#done"
    post "stories/record-spawn", to: "mutations#record_spawn"
    post "stories/block", to: "mutations#block"
    post "stories/close", to: "mutations#close"
    post "stories/status-set", to: "mutations#status_set"
    post "stories/priority", to: "mutations#priority"
  end

  # ──────────── the GitHub-shaped hierarchy — DRAWN LAST ────────────
  constraints owner: owner_segment, repo: repo_segment do
    get ":owner", to: "owners#show", as: :owner

    scope ":owner/:repo", as: :repo do
      get "", to: "repo_code#show", as: :code
      resources :issues, only: %i[index show], controller: :repo_issues
      resources :pulls, only: %i[index show], controller: :repo_pulls
      resources :projects, only: %i[index show], controller: :repo_projects
      get "actions", to: "repo_actions#index", as: :actions
      get "wiki", to: "repo_wiki#index", as: :wiki
      get "pulse", to: "repo_insights#show", as: :pulse
      get "settings", to: "repo_settings#show", as: :settings
      patch "settings", to: "repo_settings#update", as: :update_settings
    end
  end
end
