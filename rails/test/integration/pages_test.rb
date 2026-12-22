require "test_helper"

# Every page renders, against a small task domain and hub. A smoke test: the
# detailed rules have their own tests.
class PagesTest < ActionDispatch::IntegrationTest
  OWNER = { "Remote-User" => "blazetrailsdev" }.freeze

  setup do
    rfc!("0001-alpha", priority: 1, packages: [ "activerecord" ], created_on: "2026-01-01")
    rfc!("0002-beta", status: "draft")
    story!("a-one", rfc_id: "0001-alpha", est_loc: 100, cluster: "c1", paths: [ "packages/activerecord/x.ts" ])
    story!("a-two", rfc_id: "0001-alpha", deps: [ "a-one" ], pr: "trails#5", status: "in-progress",
                    claim_at: "2026-01-02T00:00:00Z", assignee: "a-two")
    story!("b-one", rfc_id: "0002-beta")
    Event.create!(at: Time.now.utc.iso8601, verb: "claim", story_id: "a-two", actor: "a-two")
  end

  test "the task-domain pages render" do
    %w[/ /rfcs /rfcs?status=draft /rfc/0001-alpha /backlog /backlog?filter=ready /story/a-two
       /search?q=alpha /graphs/parity /audits /deploys /dashboard /panes/42].each do |path|
      get path
      assert_response :success, "#{path} answered #{response.status}"
      assert_not_equal "trailmap", css_select("head title").text, "#{path} sets no title"
    end
  end

  test "the parity page's import map resolves its module and the chart it imports" do
    get "/graphs/parity"
    assert_response :success
    %w[parity-graphs parity-draw page-life].each do |name|
      assert_match %r{"/assets/#{name}\.js": "/assets/#{name}-[0-9a-f]+\.js"}, response.body
    end
  end

  test "a page's title says what it shows" do
    Story.find("a-two").update!(title: "Serve <id> & friends")
    { "/rfcs" => "RFCs: Active (1 of 2) · trailmap",
      "/rfc/0001-alpha/stories" => "#{Rfc.find("0001-alpha").title || "0001-alpha"} · Stories · RFC 0001 · active · 0/2 done · trailmap",
      "/story/a-two" => "Serve <id> & friends · in-progress · trails#5 · RFC 0001 · trailmap",
      "/story/nope" => "Story not found · nope · trailmap" }.each do |path, title|
      get path
      assert_equal title, css_select("head title").text
    end
  end

  test "a missing RFC or story is a 404 page that names the id" do
    get "/rfc/nope"
    assert_response :not_found
    assert_includes response.body, "nope"
    get "/story/nope"
    assert_response :not_found
  end

  test "the story page links its repo#N PR, in the byline and the sidebar" do
    get "/story/a-two"
    assert_response :ok
    link = '<a target="_blank" rel="noopener" href="https://github.com/blazetrailsdev/trails/pull/5">trails#5</a>'
    assert_equal 2, response.body.scan(link).length
  end

  test "the repository pages render" do
    require_hub!
    hub_repo!("trails")
    hub_repo!("tasks")
    %w[/blazetrailsdev /blazetrailsdev/trails /blazetrailsdev/trails/issues /blazetrailsdev/trails/issues?state=closed
       /blazetrailsdev/trails/issues/a-two /blazetrailsdev/trails/pulls /blazetrailsdev/trails/pulls/5
       /blazetrailsdev/trails/projects /blazetrailsdev/trails/projects/0001-alpha /blazetrailsdev/trails/actions
       /blazetrailsdev/trails/wiki /blazetrailsdev/trails/pulse /blazetrailsdev/trails/settings
       /blazetrailsdev/tasks/issues].each do |path|
      get path
      assert_response :success, "#{path} answered #{response.status}"
      assert_not_equal "trailmap", css_select("head title").text, "#{path} sets no title"
    end
  end

  # Found by `script/tandem` against development servers: the trails page
  # passed the dep-held ids and this one did not.
  test "the projects page draws a ready story held by an unresolved dependency as blocked" do
    require_hub!
    hub_repo!("trails")
    get "/blazetrailsdev/trails/projects"
    before = response.body.scan(/title="\d+ blocked"/).size
    story!("held-one", rfc_id: "0001-alpha", deps: [ Story.where.not(status: %w[done closed]).pick(:id) ])
    get "/blazetrailsdev/trails/projects"
    assert_equal before + 1, response.body.scan(/title="\d+ blocked"/).size
  end

  test "the pulls page mounts the External inbox with the fleet paths its script reads" do
    require_hub!
    hub_repo!("trails")
    get "/blazetrailsdev/trails/pulls"
    assert_response :success
    assert_includes response.body, 'id="externalPrs"'
    assert_includes response.body, 'data-repo="blazetrailsdev/trails"'
    assert_includes response.body, 'data-read="/fleet/read"'
    assert_includes response.body, 'data-control="/fleet/control"'
    assert_includes response.body, 'data-socket="/fleet/socket"'
  end

  test "an unknown owner or repository is a 404" do
    require_hub!
    get "/nobody"
    assert_response :not_found
    hub_repo!("trails")
    get "/blazetrailsdev/nothing"
    assert_response :not_found
  end

  test "turns a tab off from the form, and the tab then 404s with no restart" do
    require_hub!
    hub_repo!("tasks")
    patch "/blazetrailsdev/tasks/settings", params: { repository_setting: { wiki_enabled: "0" } }, headers: OWNER
    assert_redirected_to "/blazetrailsdev/tasks/settings"
    assert_response :see_other
    get "/blazetrailsdev/tasks/wiki"
    assert_response :not_found
    get "/blazetrailsdev/tasks"
    assert_not_includes response.body, 'href="/blazetrailsdev/tasks/wiki"'
  end

  test "sets and clears a repository's checkout path from its settings page" do
    require_hub!
    tasks = hub_repo!("tasks", checkout_path: "/checkout/tasks")
    get "/blazetrailsdev/tasks/settings", headers: OWNER
    assert_includes response.body, 'name="repository[checkout_path]"'
    patch "/blazetrailsdev/tasks/settings", params: { repository: { checkout_path: " /srv/tasks " } }, headers: OWNER
    assert_response :see_other
    assert_equal "/srv/tasks", tasks.reload.checkout_path
    patch "/blazetrailsdev/tasks/settings", params: { repository: { checkout_path: "" } }, headers: OWNER
    assert_nil tasks.reload.checkout_path
    patch "/blazetrailsdev/tasks/settings", params: { repository: { checkout_path: "/x" } }
    assert_response :not_found
  end

  test "says the spawn picker is empty because no repository has a checkout path" do
    require_hub!
    hub_repo!("trails")
    hub_repo!("tasks")
    get "/dashboard"
    assert_includes response.body, "no repository has a checkout path"
    assert_not_includes response.body, "no repos configured (FLEET_REPO_PATHS)"
    assert_includes response.body, %(Set one in <a href="/blazetrailsdev/tasks/settings">blazetrailsdev/tasks's settings</a>.)
  end

  test "assigns only the six switches, never repository_id or id" do
    require_hub!
    tasks = hub_repo!("tasks")
    trails = hub_repo!("trails")
    row = tasks.settings
    patch "/blazetrailsdev/tasks/settings",
          params: { repository_setting: { pulls_enabled: "1", repository_id: trails.id, id: 999 } }, headers: OWNER
    assert_equal tasks.id, row.reload.repository_id
    assert_equal 1, RepositorySetting.where(repository_id: trails.id).count
  end

  test "writes a settings row on the first save of a repository without one" do
    require_hub!
    tasks = hub_repo!("tasks")
    tasks.settings.destroy!
    patch "/blazetrailsdev/tasks/settings", params: { repository_setting: { insights_enabled: "0" } }, headers: OWNER
    assert_response :see_other
    row = RepositorySetting.find_by!(repository_id: tasks.id)
    assert_equal false, row.insights_enabled
    assert_equal true, row.wiki_enabled
  end

  test "refuses a settings change from anyone who is not the owner or an admin" do
    require_hub!
    tasks = hub_repo!("tasks")
    reader = Owner.create!(login: "settings-reader", kind: "user")
    admin = Owner.create!(login: "settings-admin", kind: "user")
    RepositoryCollaborator.create!(repository: tasks, owner: reader, role: "read")
    RepositoryCollaborator.create!(repository: tasks, owner: admin, role: "admin")
    wiki_off = { repository_setting: { wiki_enabled: "0" } }

    patch "/blazetrailsdev/tasks/settings", params: wiki_off
    assert_response :not_found
    patch "/blazetrailsdev/tasks/settings", params: wiki_off, headers: { "Remote-User" => "settings-reader" }
    assert_response :not_found
    assert tasks.settings.reload.wiki_enabled

    get "/blazetrailsdev/tasks/settings"
    assert_not_includes response.body, 'name="_method"'

    patch "/blazetrailsdev/tasks/settings", params: wiki_off, headers: { "Remote-User" => "settings-admin" }
    assert_response :see_other
    assert_not tasks.settings.reload.wiki_enabled
  end
end
