require "test_helper"
require "support/stand_in_ringo"

# FleetController against a stand-in ringo: the WebSocket handshake's guards,
# the pane screen relay, and the reads and controls it forwards.
class FleetControllerTest < ActionDispatch::IntegrationTest
  include StandInRingo

  test "socket refuses a handshake from another origin, or none" do
    with_ringo({}) do
      get "/fleet/socket"
      assert_response :not_found
      get "/fleet/socket", headers: { "Origin" => "https://elsewhere.example" }
      assert_response :not_found
    end
  end

  test "socket answers 426 to a same-origin request that is not a WebSocket" do
    with_ringo({}) { get "/fleet/socket", headers: { "Origin" => "http://www.example.com" } }
    assert_response :upgrade_required
    assert_equal "This endpoint speaks WebSocket only", response.body
  end

  test "socket says ringo is not configured" do
    without_ringo { get "/fleet/socket", headers: { "Origin" => "http://www.example.com" } }
    assert_response :service_unavailable
  end

  test "screen rejects a bad pane id or an oversized hash before asking ringo" do
    asked = []
    with_ringo({}, asked: asked) do
      get "/fleet/pane/%2542/screen"
      assert_response :bad_request
      get "/fleet/pane/42/screen", params: { have: "x" * (Fleet::SCREEN_HASH_MAX + 1) }
      assert_response :bad_request
    end
    assert_empty asked
  end

  test "screen relays ringo's JSON, with the hash it already has" do
    asked = []
    with_ringo({ "/pane/42/screen?have=abc" => [ 200, '{"exists":true,"hash":"abd"}' ] }, asked: asked) do
      get "/fleet/pane/42/screen", params: { have: "abc" }
    end
    assert_response :success
    assert_equal({ "exists" => true, "hash" => "abd" }, JSON.parse(response.body))
    assert_equal [ "/pane/42/screen?have=abc" ], asked
  end

  test "screen answers 200 exists:false for a gone pane, whatever ringo's status" do
    with_ringo({ "/pane/7/screen" => [ 404, '{"exists":false}' ] }) { get "/fleet/pane/7/screen" }
    assert_response :success
    assert_equal({ "exists" => false }, JSON.parse(response.body))
  end

  test "screen passes any other failure through" do
    with_ringo({}) { get "/fleet/pane/7/screen" }
    assert_response :bad_gateway
  end

  test "reviewers and the named reads relay ringo's answer" do
    answers = { "/reviewer/list" => [ 200, "[]" ], "/reviewer/drain-status?agent=codex" => [ 200, "{}" ], "/cpu" => [ 200, "{}" ] }
    asked = []
    with_ringo(answers, asked: asked) do
      get "/fleet/reviewers"
      assert_response :success
      get "/fleet/read/drain-status", params: { agent: "codex" }
      assert_response :success
      get "/fleet/read/cpu"
      assert_response :success
      get "/fleet/read/nope"
      assert_response :not_found
    end
    assert_equal answers.keys, asked
  end

  test "a trust grant or held-review read forwards repo, and refuses one without it" do
    answers = {
      "/api/pr-trust?repo=blazetrailsdev%2Ftrails" => [ 200, "[]" ],
      "/api/external-on-trusted?repo=blazetrailsdev%2Ftrails" => [ 200, "[]" ]
    }
    asked = []
    with_ringo(answers, asked: asked) do
      get "/fleet/read/pr-trust", params: { repo: "blazetrailsdev/trails" }
      assert_response :success
      get "/fleet/read/external-on-trusted", params: { repo: "blazetrailsdev/trails" }
      assert_response :success
      get "/fleet/read/pr-trust", params: { repo: "trails" }
      assert_response :bad_request
    end
    assert_equal answers.keys, asked
  end

  test "an external review read forwards repo and pr, and refuses a read without both" do
    answers = { "/api/external-reviews?repo=blazetrailsdev%2Ftrails&pr=12" => [ 200, "{}" ] }
    asked = []
    with_ringo(answers, asked: asked) do
      get "/fleet/read/external-review", params: { repo: "blazetrailsdev/trails", pr: "12" }
      assert_response :success
      get "/fleet/read/external-review", params: { repo: "trails", pr: "12" }
      assert_response :bad_request
    end
    assert_equal [ "/api/external-reviews?repo=blazetrailsdev%2Ftrails&pr=12" ], asked
  end

  test "control forwards an allowlisted path and refuses anything else" do
    posted = []
    relay = lambda do |url, body:, content_type:, timeout:|
      posted << [ url, body ]
      Net::HTTPOK.new("1.1", "200", "").tap { |r| r.instance_variable_set(:@body, "ok"); r.instance_variable_set(:@read, true) }
    end
    with_ringo({}) do
      Fleet::Relay.stub(:post, relay) do
        post "/fleet/control/spawnloop/dashboard-spawn", params: "x=1", headers: { "CONTENT_TYPE" => "application/x-www-form-urlencoded" }
        assert_response :success
        assert_equal "ok", response.body
        post "/fleet/control/reviewer/config", params: '{"spawn_model":"opus"}', headers: { "CONTENT_TYPE" => "application/json" }
        assert_response :success
        post "/fleet/control/rm-rf"
        assert_response :not_found
      end
    end
    assert_equal [
      [ "#{StandInRingo::BASE}/spawnloop/dashboard-spawn", "x=1" ],
      [ "#{StandInRingo::BASE}/reviewer/config", '{"spawn_model":"opus"}' ]
    ], posted
  end

  test "control forwards agent/setup with the agent's name, and refuses one without a bare name" do
    posted = []
    relay = lambda do |url, body:, content_type:, timeout:|
      posted << url
      Net::HTTPOK.new("1.1", "200", "").tap { |r| r.instance_variable_set(:@body, "ok"); r.instance_variable_set(:@read, true) }
    end
    with_ringo({}) do
      Fleet::Relay.stub(:post, relay) do
        post "/fleet/control/agent/setup?name=conductor"
        assert_response :success
        post "/fleet/control/agent/setup?name=../x"
        assert_response :bad_request
        assert_equal "name is required", response.body
        post "/fleet/control/agent/setup"
        assert_response :bad_request
        post "/fleet/control/agent/setup?name[]=conductor"
        assert_response :bad_request
      end
    end
    assert_equal [ "#{StandInRingo::BASE}/agent/setup?name=conductor" ], posted
  end

  test "control says no ringo is configured before it looks at agent/setup's name" do
    post "/fleet/control/agent/setup?name=../x"
    assert_response :service_unavailable
  end

  test "message forwards one line to ringo's send endpoint and passes refusals through" do
    posted = []
    answers = { "/pane/42/send" => [ 204, "" ], "/pane/7/send" => [ 410, "pane %7 has exited; nothing was sent" ] }
    relay = lambda do |url, body:, content_type:, timeout:|
      path = url.delete_prefix(StandInRingo::BASE)
      posted << [ path, body, content_type ]
      ringo_response(*answers.fetch(path))
    end
    with_ringo({}) do
      Fleet::Relay.stub(:post, relay) do
        post "/fleet/pane/42/send", params: { text: "yes, go ahead" }, as: :json
        assert_response :no_content
        post "/fleet/pane/7/send", params: { text: "hi" }, as: :json
        assert_response :gone
        assert_equal "pane %7 has exited; nothing was sent", response.body
        post "/fleet/pane/x1/send", params: { text: "hi" }, as: :json
        assert_response :bad_request
        post "/fleet/pane/42/send", params: { text: "" }, as: :json
        assert_response :bad_request
        post "/fleet/pane/42/send", params: { text: "é" * 2049 }, as: :json
        assert_response :bad_request
        assert_equal "message is longer than 4096 bytes", response.body
      end
    end
    assert_equal [ [ "/pane/42/send", '{"text":"yes, go ahead"}', "application/json" ],
                   [ "/pane/7/send", '{"text":"hi"}', "application/json" ] ], posted
  end

  test "a preview refuses every control, message and key press without calling ringo" do
    was = Rails.configuration.x.preview.pr
    Rails.configuration.x.preview.pr = "160"
    posted = []
    with_ringo({}) do
      Fleet::Relay.stub(:post, ->(url, **) { posted << url }) do
        post "/fleet/control/merge-pr", params: { pr: 7 }, as: :json
        assert_response :forbidden
        assert_equal "read-only preview: fleet controls are off", response.body
        post "/fleet/pane/42/send", params: { text: "yes" }, as: :json
        assert_response :forbidden
        post "/fleet/pane/42/keys", params: { keys: [ "Enter" ] }, as: :json
        assert_response :forbidden
      end
    end
    assert_empty posted
  ensure
    Rails.configuration.x.preview.pr = was
  end

  test "message says ringo is not configured" do
    without_ringo { post "/fleet/pane/42/send", params: { text: "hi" }, as: :json }
    assert_response :service_unavailable
  end

  test "keys forwards allowlisted keys to ringo's keys endpoint and refuses any other" do
    posted = []
    relay = lambda do |url, body:, content_type:, timeout:|
      posted << [ url.delete_prefix(StandInRingo::BASE), body ]
      ringo_response(204, "")
    end
    with_ringo({}) do
      Fleet::Relay.stub(:post, relay) do
        post "/fleet/pane/42/keys", params: { keys: [ "Down", "Enter" ] }, as: :json
        assert_response :no_content
        post "/fleet/pane/42/keys", params: { keys: [ "C-c" ] }, as: :json
        assert_response :bad_request
        assert_equal "key C-c is not one of Enter, Up, Down, Left, Right, Escape, Tab", response.body
        post "/fleet/pane/42/keys", params: { keys: [] }, as: :json
        assert_response :bad_request
        post "/fleet/pane/x1/keys", params: { keys: [ "Enter" ] }, as: :json
        assert_response :bad_request
      end
    end
    assert_equal [ [ "/pane/42/keys", '{"keys":["Down","Enter"]}' ] ], posted
  end

  test "keys drops a null key as deep_munge does, and presses the rest" do
    posted = []
    relay = lambda do |url, body:, content_type:, timeout:|
      posted << body
      ringo_response(204, "")
    end
    with_ringo({}) do
      Fleet::Relay.stub(:post, relay) do
        post "/fleet/pane/42/keys", params: { keys: [ "Enter", nil ] }, as: :json
        assert_response :no_content
      end
    end
    assert_equal [ '{"keys":["Enter"]}' ], posted
  end

  test "pane_keys_problem refuses a nil key rather than passing it" do
    assert_equal "key  is not one of Enter, Up, Down, Left, Right, Escape, Tab", Fleet.pane_keys_problem([ "Enter", nil ])
  end
end
