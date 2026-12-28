require "test_helper"
require "support/stand_in_ringo"
require "open3"

# The actions the page smoke test does not request: one audit and its raw
# file, a deploy log, the probes, and the parity chart's data.
class EndpointsTest < ActionDispatch::IntegrationTest
  include StandInRingo

  def with_config(node, key, value)
    holder = Rails.configuration.x.public_send(node)
    previous = holder.public_send(key)
    holder.public_send(:"#{key}=", value)
    yield
  ensure
    holder.public_send(:"#{key}=", previous)
  end

  # ── audits ──

  test "audits show renders one audit inline; raw serves it sandboxed" do
    audit!("sweep", "md", "---\na: b\n---\n# Sweep\n\nfound *it*", Time.utc(2026, 10, 27, 10, 15))
    audit!("page", "html", "<p>hi</p>", Time.utc(2026, 10, 27, 10, 16))

    get "/audits/sweep-20261027T101500Z.md"
    assert_response :success
    assert_includes response.body, "<em>it</em>"

    get "/audits/sweep-20261027T101500Z.md/raw"
    assert_response :success
    assert_equal "sandbox allow-scripts", response.headers["Content-Security-Policy"]
    assert_includes response.body, "<em>it</em>"
    assert_not_includes response.body, "a: b"

    get "/audits/page-20261027T101600Z.html/raw"
    assert_equal "<p>hi</p>", response.body

    get "/audits/missing-20261027T101500Z.md"
    assert_response :not_found
  end

  test "audits lists an audit of several passes once, opens its latest, and keeps an earlier pass's url" do
    audit!("sweep", "md", "# Sweep one", Time.utc(2026, 8, 10))
    audit!("sweep", "md", "# Sweep two", Time.utc(2026, 8, 20))
    audit!("sweep", "html", "<p>three</p>", Time.utc(2026, 9, 2))
    audit!("once", "md", "# Once", Time.utc(2026, 8, 15))

    get "/audits"
    assert_select "a.audit-item", 2
    assert_select "a.audit-item.active[href='/audits/sweep-20260902T000000Z.html'] .audit-count", "3 passes"
    assert_select "iframe[src='/audits/sweep-20260902T000000Z.html/raw']"
    assert_equal %w[/audits/sweep-20260810T000000Z.md /audits/sweep-20260820T000000Z.md /audits/sweep-20260902T000000Z.html],
                 css_select("a.audit-pass").map { |a| a["href"] }
    assert_select "a.audit-pass.active[aria-current=page]", "3"
    assert_select ".audit-passes", /latest of 3/

    get "/audits/sweep-20260820T000000Z.md"
    assert_includes response.body, "<h1>Sweep two</h1>"
    assert_select "a.audit-item.active[href='/audits/sweep-20260902T000000Z.html']"
    assert_select "a.audit-pass.active", "2"
    assert_select ".audit-passes a[href='/audits/sweep-20260902T000000Z.html']", "Open the latest"

    get "/audits/once-20260815T000000Z.md"
    assert_select ".audit-passes", 0
  end

  test "audits raw 404s an audit whose file is missing" do
    lost = audit!("lost", "html", "<p>lost</p>", Time.utc(2026, 8, 10))
    lost.body.blob.service.delete(lost.body.key)

    get "/audits/lost-20260810T000000Z.html/raw"

    assert_response :not_found
    assert_match %r{\Atext/plain}, response.media_type
    assert_equal "The report lost-20260810T000000Z.html could not be read: its file is missing.", response.body
  end

  test "audits names an audit whose file is missing and still renders the page" do
    lost = audit!("lost", "md", "# Lost", Time.utc(2026, 8, 10))
    lost.body.blob.service.delete(lost.body.key)

    get "/audits/lost-20260810T000000Z.md"

    assert_response :success
    assert_includes response.body, "The report <code>lost-20260810T000000Z.md</code> could not be read: its file is missing."
  end

  def audit!(slug, format, body, written_at)
    Audit.create!(slug: slug, title: slug, format: format, written_at: written_at).tap do |audit|
      audit.body.attach(io: StringIO.new(body), filename: "#{slug}.#{format}")
    end
  end

  # ── deploys ──

  # A script in an `.html` audit runs in its sandbox and can send a form POST,
  # Origin null. The API skips forgery protection, so LoopbackOnly refuses it.
  test "the loopback API refuses a browser's write, Origin null" do
    rfc!("0001-a")
    story!("s1", rfc_id: "0001-a")
    post "/stories/claim", params: { ids: [ "s1" ], assignee: "page" }, headers: LOOPBACK.merge("HTTP_ORIGIN" => "null")
    assert_response :not_found
    assert_nil Story.find("s1").assignee

    post "/stories/claim", params: { ids: [ "s1" ], assignee: "cli" }.to_json,
      headers: LOOPBACK.merge("CONTENT_TYPE" => "application/json")
    assert_response :success
    assert_equal "cli", Story.find("s1").assignee
  end

  test "deploys log relays ringo's log and status" do
    with_ringo({ "/deploys/output?id=run%201" => [ 200, "line one\n" ] }) do
      get "/deploys/log", params: { id: "run 1" }
      assert_response :success
      assert_equal "line one\n", response.body
      get "/deploys/log"
      assert_response :not_found
    end
    without_ringo { get "/deploys/log", params: { id: "x" } }
    assert_response :service_unavailable
  end

  # ── probes ──

  test "ready is ok with a database, stories, migrations and a writable checkout" do
    rfc!("0001-a")
    story!("s", rfc_id: "0001-a")
    Dir.mktmpdir do |dir|
      Open3.capture2e("git", "init", "-q", dir)
      Open3.capture2e("git", "-C", dir, "config", "user.name", "T")
      Open3.capture2e("git", "-C", dir, "config", "user.email", "t@example.com")
      with_config(:tasks, :dir, dir) { get "/up/ready", headers: LOOPBACK }
    end
    body = JSON.parse(response.body)
    assert_response :success, body.inspect
    assert_equal({ "status" => "ok", "failing" => [] }, body.slice("status", "failing"))
    assert_equal 1, body.dig("checks", "stories", "count")
  end

  test "ready sweeps a probe directory orphaned by a kill, but not a concurrent one" do
    Dir.mktmpdir do |dir|
      Open3.capture2e("git", "init", "-q", dir)
      Dir.mkdir(old = File.join(dir, ".up-ready-killed"))
      Dir.mkdir(File.join(dir, ".up-ready-running"))
      File.utime(10.minutes.ago.to_time, 10.minutes.ago.to_time, old)
      with_config(:tasks, :dir, dir) { get "/up/ready", headers: LOOPBACK }
      assert_equal true, JSON.parse(response.body).dig("checks", "checkout", "ok")
      assert_equal %w[.up-ready-running], Dir.glob(".up-ready-*", base: dir)
    end
  end

  test "ready goes red when the database file was replaced after the connection opened it" do
    Dir.mktmpdir do |dir|
      file = File.join(dir, "replaced.db")
      File.write(file, "opened")
      TasksDatabase.record!(file)
      File.write("#{file}.restored", "restored")
      File.rename("#{file}.restored", file)
      ENV["TASKS_DATABASE"] = file
      get "/up/ready", headers: LOOPBACK
      assert_match(/replaced\.db was replaced: the connection opened dev \d+ ino \d+, and the path is now dev \d+ ino \d+/,
                   JSON.parse(response.body).dig("checks", "database", "error"))
    end
  ensure
    ENV.delete("TASKS_DATABASE")
    TasksDatabase.identity = nil
  end

  test "stays ready when the database is ahead of the release, and says so" do
    head = Story.connection_pool.migration_context.migrations.last.version
    Story.connection.execute("INSERT INTO schema_migrations (version) VALUES ('#{head + 1}')")
    get "/up/ready", headers: LOOPBACK
    body = JSON.parse(response.body)
    assert_not_includes body["failing"], "migrations"
    assert_equal({ "ok" => true, "expected" => head, "actual" => head + 1,
                   "warning" => "schema_migrations is at #{head + 1}, and db/migrate expects #{head}: the database is ahead of this release" },
                 body.dig("checks", "migrations"))
  ensure
    Story.connection.execute("DELETE FROM schema_migrations WHERE version = '#{head + 1}'") if head
  end

  test "ready goes red when the database is behind the release" do
    head = Story.connection_pool.migration_context.migrations.last.version
    Story.connection.execute("DELETE FROM schema_migrations WHERE version = '#{head}'")
    get "/up/ready", headers: LOOPBACK
    check = JSON.parse(response.body).dig("checks", "migrations")
    assert_equal false, check["ok"]
    assert_match(/and db\/migrate expects #{head}: a migration did not run/, check["error"])
  ensure
    Story.connection.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES ('#{head}')") if head
  end

  test "goes red when the hub is ahead of the release" do
    require_hub!
    head = Hub.connection_pool.migration_context.migrations.last.version
    Hub.connection.execute("INSERT INTO schema_migrations (version) VALUES ('#{head + 1}')")
    get "/up/ready", headers: LOOPBACK
    body = JSON.parse(response.body)
    assert_includes body["failing"], "hub_migrations"
    assert_equal "schema_migrations is at #{head + 1}, and db/hub-migrate expects #{head}: the database is ahead of this release",
                 body.dig("checks", "hub_migrations", "error")
  ensure
    Hub.connection.execute("DELETE FROM schema_migrations WHERE version = '#{head + 1}'") if head
  end

  test "ready goes red on the hub head alone when its last migration did not run" do
    require_hub!
    head = Hub.connection_pool.migration_context.migrations.last.version
    Hub.connection.execute("DELETE FROM schema_migrations WHERE version = '#{head}'")
    get "/up/ready", headers: LOOPBACK
    check = JSON.parse(response.body).dig("checks", "hub_migrations")
    assert_equal false, check["ok"]
    assert_match(/and db\/hub-migrate expects #{head}: a migration did not run/, check["error"])
  ensure
    Hub.connection.execute("INSERT INTO schema_migrations (version) VALUES ('#{head}')") if head
  end

  test "ready names each failing check" do
    with_config(:tasks, :dir, "/nonexistent/tasks") { get "/up/ready", headers: LOOPBACK }
    assert_response :service_unavailable
    body = JSON.parse(response.body)
    assert_equal %w[stories checkout git_identity], body["failing"]
    assert_equal "the stories table is empty", body.dig("checks", "stories", "error")
  end

  test "deep answers the queue's size, and down past its bound" do
    Story.stub(:ready_queue, [ [ 1, 2 ], nil ]) { get "/up/deep", headers: LOOPBACK }
    assert_response :success
    assert_equal "ok", JSON.parse(response.body)["status"]
    assert_equal 2, JSON.parse(response.body).dig("ready", "rows")

    previous = ProbesController.deep_timeout
    ProbesController.deep_timeout = 0.05
    slow = -> { sleep 0.3; [ [], nil ] }
    Story.stub(:ready_queue, slow) { get "/up/deep", headers: LOOPBACK }
    assert_response :service_unavailable
    assert_match(/\Atimeout: /, JSON.parse(response.body)["error"])
  ensure
    ProbesController.deep_timeout = previous if previous
    ProbesController.in_flight&.join
  end

  test "the probes answer loopback only" do
    get "/up/ready"
    assert_response :not_found
  end

  # ── parity data ──

  test "parity data refuses an unknown metric or too many packages" do
    get "/graphs/parity/data", params: { metric: "nope" }
    assert_equal({ "error" => "unknown metric nope" }, JSON.parse(response.body))
    get "/graphs/parity/data", params: { packages: (1..9).map { "p#{_1}" }.join(",") }
    assert_equal({ "error" => "at most 8 packages at a time" }, JSON.parse(response.body))
  end

  test "parity data says the projection is empty" do
    get "/graphs/parity/data"
    assert_response :success
    assert_match(/\AThe parity projection is empty/, JSON.parse(response.body)["error"])
  end

  test "parity data charts the refreshed projection in ringo's shape" do
    require_hub!
    PullRequest.create!(number: 1, merge_commit_sha: "a", merged_at: "2026-01-01T09:00:00Z")
    ApiCompareStat.create!(merge_commit_sha: "a", pr_number: 1, package: "ar", matched: 1, total: 2, percent: 50, misplaced: 1, missing: 0)
    get "/graphs/parity/data", params: { packages: "ar,zz", days: "all" }
    body = JSON.parse(response.body)
    assert_equal [ "api" ], body["metrics_selected"]
    assert_equal({ "api" => %w[misplaced missing] }, body["gaps_by_metric"])
    assert_equal [ "ar" ], body["packages"]
    assert_equal [ "zz" ], body["unknown_packages"]
    assert_equal [ { "metric" => "api", "package" => "ar", "repository" => "blazetrailsdev/trails", "points" => [
      { "date" => "2026-01-01", "pr" => 1, "percent" => 50, "matched" => 1, "total" => 2, "gaps" => { "misplaced" => 1, "missing" => 0 } }
    ] } ], body["series"]
  end
end
