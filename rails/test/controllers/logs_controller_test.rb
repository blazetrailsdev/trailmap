require "test_helper"
require "minitest/mock"

class LogsControllerTest < ActionDispatch::IntegrationTest
  setup do
    require_hub!
    UiAction.delete_all
    @x = Rails.configuration.x.web_push
    @was = [ @x.public_key, @x.private_key ]
    @x.public_key = @x.private_key = nil
  end

  teardown do
    @x.public_key, @x.private_key = @was if @x
  end

  test "kept_params drops routing noise and cuts a long string" do
    kept = UiAction.kept_params({ "controller" => "x", "action" => "y", "id" => "42", "text" => "a" * (UiAction::PARAM_MAX_CHARS + 5) })
    assert_equal %w[id text], kept.keys
    assert_equal UiAction::PARAM_MAX_CHARS + 1, kept["text"].length
    assert_equal({ "text" => "hi", "meta" => { "other" => 1 } }, UiAction.kept_params({ "text" => "hi", "fleet" => { "text" => "hi" }, "meta" => { "other" => 1 } }))
  end

  test "records a page's POST, with its filtered params, status and who" do
    post push_test_path, params: { endpoint: "https://push.example/1", api_token: "s3cret" }, headers: { "HTTP_REMOTE_USER" => "dean" }
    assert_response 503

    row = UiAction.sole
    assert_equal [ "POST", "/push-test", "push_tests", "deliver", 503, "dean" ],
                 [ row.verb, row.path, row.controller, row.action, row.status, row.actor ]
    assert_equal "[FILTERED]", row.params["endpoint"]
    assert_equal "[FILTERED]", row.params["api_token"]
    assert_not row.params.key?("controller")
  end

  test "kept_params hides a push subscription and an email address at any depth" do
    assert_equal({ "endpoint" => "[FILTERED]", "p256dh" => "[FILTERED]", "auth" => "[FILTERED]", "to" => "[FILTERED]", "author" => "dean", "sub" => { "auth" => "[FILTERED]" } },
                 UiAction.kept_params({ "endpoint" => "https://push/1", "p256dh" => "k", "auth" => "a", "to" => "me@example.com", "author" => "dean", "sub" => { "auth" => "x" } }))
  end

  test "kept_params cuts nested strings by character" do
    kept = UiAction.kept_params({ "text" => "😀" * (UiAction::PARAM_MAX_CHARS + 1), "meta" => { "note" => "a" * (UiAction::PARAM_MAX_CHARS + 1) } })
    assert_equal UiAction::PARAM_MAX_CHARS + 1, kept["text"].length
    assert_equal UiAction::PARAM_MAX_CHARS + 1, kept["meta"]["note"].length
  end

  test "records the status a rescue_from handler answered, not the exception it rescued" do
    rfc!("0001-x", title: "x")
    RfcSession.stub(:start, ->(*) { raise RfcSession::Refusal.new("ringo said no", 409) }) do
      post "/rfc/0001-x/session/messages", params: {}, as: :json
    end
    assert_response :conflict
    assert_equal 409, UiAction.sole.status
  end

  test "records an exception nothing rescued with the status it becomes" do
    patch "/nobody/nothing/settings", params: {}
    assert_response :not_found
    assert_equal 404, UiAction.sole.status
  end

  test "does not count a session start as a message" do
    UiAction.record(actor: nil, verb: "POST", path: "/rfc/r/session/messages", controller: "rfc_sessions", action: "create", params: { id: "r" }, status: 200)
    UiAction.record(actor: nil, verb: "POST", path: "/rfc/r/session/messages", controller: "rfc_sessions", action: "create", params: { id: "r", text: "hi" }, status: 200)
    assert_equal 1, UiAction.of_kind("messages").count
  end

  test "records a request whose CSRF token is refused, with the 422 it becomes" do
    was = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    post push_test_path, params: {}
    assert_response :unprocessable_entity
    assert_equal [ "push_tests", "deliver", 422 ], UiAction.sole.then { |r| [ r.controller, r.action, r.status ] }
  ensure
    ActionController::Base.allow_forgery_protection = was
  end

  test "does not record a GET" do
    get push_test_path
    assert_equal 0, UiAction.count
  end

  test "does not record the loopback API" do
    post "/stories/claim", params: { ids: [], assignee: "x" }, as: :json, headers: LOOPBACK
    assert_equal 0, UiAction.count
  end

  test "newest_first orders by created_at, then id, descending" do
    %w[/a /b /c].each { |path| UiAction.record(actor: nil, verb: "POST", path: path, controller: "x", action: "y", params: {}, status: 200) }
    assert_equal %w[/c /b /a], UiAction.newest_first.pluck(:path)
  end

  test "has a tab per kind, counted, and lists only the selected kind" do
    UiAction.record(actor: nil, verb: "POST", path: "/story/s1/top", controller: "story_pages", action: "top_queue", params: { id: "s1" }, status: 303)
    UiAction.record(actor: nil, verb: "POST", path: "/fleet/pane/7/send", controller: "fleet", action: "message", params: { id: "7", text: "hi" }, status: 502)
    get log_path(kind: "failed")
    assert_match %r{href="/log\?kind=failed"[^>]*aria-current="page">Failed <span class="Counter">1<}, response.body
    assert_match %r{href="/log">All <span class="Counter">2<}, response.body
    assert_includes response.body, "Sent a message to"
    assert_not_includes response.body, "Moved to the top of the queue"
  end

  test "lists the actions newest first on /log" do
    UiAction.record(actor: nil, verb: "POST", path: "/rfc/0001/session/messages", controller: "rfc_sessions", action: "create", params: { text: "first message" }, status: 200)
    UiAction.record(actor: "dean", verb: "POST", path: "/fleet/pane/7/send", controller: "fleet", action: "message", params: { id: "7", text: "second <b>message</b>" }, status: 200)
    get log_path
    assert_response :success
    assert_operator response.body.index("Sent a message to"), :<, response.body.index("Messaged the session for")
    assert_includes response.body, 'href="/panes/7"'
    assert_includes response.body, "second &lt;b&gt;message&lt;/b&gt;"
  end
end
