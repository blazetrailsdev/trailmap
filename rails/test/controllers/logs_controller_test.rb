require "test_helper"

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
    post push_test_path, params: { endpoint: "https://push.example/1", api_token: "s3cret" }, headers: { "Remote-User" => "dean" }
    assert_response 503

    row = UiAction.sole
    assert_equal [ "POST", "/push-test", "push_tests", "deliver", 503, "dean" ],
                 [ row.verb, row.path, row.controller, row.action, row.status, row.actor ]
    assert_equal "https://push.example/1", row.params["endpoint"]
    assert_equal "[FILTERED]", row.params["api_token"]
    assert_not row.params.key?("controller")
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

  test "lists the actions newest first on /log" do
    UiAction.record(actor: nil, verb: "POST", path: "/rfc/0001/session/messages", controller: "rfc_sessions", action: "create", params: { text: "first message" }, status: 200)
    UiAction.record(actor: "dean", verb: "POST", path: "/fleet/pane/7/send", controller: "fleet", action: "message", params: { text: "second <b>message</b>" }, status: 200)
    get log_path
    assert_response :success
    assert_operator response.body.index("fleet#message"), :<, response.body.index("rfc_sessions#create")
    assert_includes response.body, "second &lt;b&gt;message&lt;/b&gt;"
  end
end
