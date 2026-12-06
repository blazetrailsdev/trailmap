require "test_helper"
require "support/stand_in_ringo"

# The RFC page's Session tab, ported from
# ../../test/controllers/rfc-session.test.ts: `RfcSession` and
# `RfcSessionsController` against a stand-in ringo that serves
# `/rfc-session/*` and `/api/rfc-spawns` from memory.
class RfcSessionTest < ActionDispatch::IntegrationTest
  include StandInRingo

  RFC = "0136-trailmap".freeze

  setup do
    rfc!(RFC, title: "trailmap")
    @live = nil
    @turns = []
    @posts = []
    @panes = 60
    @spawns = []
    @send = nil
    @start = nil
  end

  # ringo's answers, from this test's own state. Not `with_ringo`, whose
  # answers are a fixed map: these change as the session is driven.
  def ringo(&block)
    get = lambda do |url, timeout:|
      code, body = case URI(url).path
      when "/rfc-session/status" then [ 200, { state: @live ? "live" : (@session ? "parked" : "none"), pane: @live.to_s, sessionId: @session.to_s, lastScreen: (@live ? nil : "❯ first") }.compact.to_json ]
      when "/rfc-session/transcript" then @turns.empty? ? [ 404, "no transcript for that session\n" ] : [ 200, @turns.to_json ]
      when "/api/rfc-spawns" then [ 200, @spawns.to_json ]
      else StandInRingo::PROXY_PAGE
      end
      ringo_response(code, body)
    end
    post = lambda do |url, body:, content_type:, timeout:|
      request = JSON.parse(body)
      @posts << url.delete_prefix(StandInRingo::BASE)
      next ringo_response(*@send) if @send.is_a?(Array) && url.end_with?("/send")
      next ringo_response(*@start) if @start && url.end_with?("/start")
      @send&.call
      # ringo keeps a live pane only for the same session id: a start under another opens a new one.
      @live = nil if url.end_with?("/start") && @session != request["sessionId"]
      @session = request["sessionId"]
      resumed = @live.nil?
      @live ||= "%#{@panes += 1}"
      if url.end_with?("/start")
        @turns << { type: "assistant", message: { content: [ { type: "text", text: "Read #{RFC}. Ask away." } ] } }
      else
        @turns << { type: "user", message: { content: request["text"] } }
        @turns << { type: "assistant", message: { content: [ { type: "text", text: "You said: #{request["text"]}" }, { type: "tool_use" } ] } }
      end
      ringo_response(200, { pane: @live, resumed: resumed }.to_json)
    end
    ringo_base { Fleet::Relay.stub(:get, get) { Fleet::Relay.stub(:post, post, &block) } }
  end

  # A ringo origin configured, with whatever answers the block stubs in.
  def ringo_base
    previous = ENV["RINGO_BASE"]
    ENV["RINGO_BASE"] = StandInRingo::BASE
    Setting.forget_resolved
    yield
  ensure
    ENV["RINGO_BASE"] = previous
    Setting.forget_resolved
  end

  def state = JSON.parse(response.body)

  def say(text = nil)
    post "/rfc/#{RFC}/session/messages", params: { text: text }.compact.to_json, headers: { "CONTENT_TYPE" => "application/json" }
  end

  test "saves the session id before it asks ringo to start" do
    without_ringo { assert_raises(RfcSession::Refusal) { RfcSession.start(RFC) } }
    saved = RfcSession.find_by!(rfc_id: RFC)
    assert_match(/\A[0-9a-f-]{36}\z/, saved.session_id)
    assert_equal "starting", saved.state

    ringo do
      started, twin = RfcSession.start(RFC), RfcSession.start(RFC)
      assert_equal [ saved.session_id, saved.session_id ], [ started.session_id, twin.session_id ]
      assert_equal "%61", started.pane
    end
    assert_equal 1, RfcSession.count
  end

  test "keeps the text of a transcript's turns and drops tool calls, meta records and slash commands" do
    turns = RfcSession.turns([
      { "type" => "user", "isMeta" => true, "message" => { "content" => "caveat" } },
      { "type" => "user", "message" => { "content" => [ { "type" => "tool_result", "content" => "ok" } ] } },
      { "type" => "assistant", "message" => { "content" => [ { "type" => "text", "text" => "a" }, { "type" => "tool_use" }, { "type" => "text", "text" => "b" } ] } },
      { "type" => "user", "message" => { "content" => "<command-name>/exit</command-name>" } },
      { "type" => "user", "message" => { "content" => "<local-command-stdout>Catch you later!</local-command-stdout>" } },
      { "type" => "user", "message" => { "content" => "\u00a0\ufeff" } },
      { "type" => "summary" }
    ])
    assert_equal [ { role: "assistant", text: "a\n\nb" } ], turns
  end

  test "reports no session before a start" do
    ringo { get "/rfc/#{RFC}/session/state" }
    assert_response :ok
    assert_equal({ "state" => "none", "pane" => nil, "sessionId" => nil, "lastDialogAt" => nil, "lastScreen" => nil, "turns" => [] }, state)
  end

  test "starts the session on a post with no text, then sends one with it" do
    ringo do
      say
      assert_equal %w[starting %61], state.values_at("state", "pane")
      get "/rfc/#{RFC}/session/state"
      assert_equal [ "live", RfcSession.find_by!(rfc_id: RFC).session_id ], state.values_at("state", "sessionId")
      say "hello"
      assert_equal %w[live %61], state.values_at("state", "pane")
      get "/rfc/#{RFC}/session/state"
      assert_equal({ "role" => "assistant", "text" => "You said: hello" }, state["turns"].last)
    end
    assert_equal %w[/rfc-session/start /rfc-session/send], @posts
  end

  test "parks a start that was never seen live, and never starts its session id a second time" do
    ringo do
      say
      @live = nil
      get "/rfc/#{RFC}/session/state"
      assert_equal [ "parked", nil ], state.values_at("state", "pane")
      say
      assert_equal [ "parked", nil ], state.values_at("state", "pane")
      assert_equal [ "/rfc-session/start" ], @posts
      say "back?"
      assert_equal "live", state["state"]
    end
  end

  test "reads ringo before it starts an existing starting row with no pane, and parks one Claude already wrote a transcript for" do
    ringo do
      say
      @live = nil
      RfcSession.where(rfc_id: RFC).update_all(pane: nil)
      @posts.clear
      say
      assert_equal [ "parked", nil ], state.values_at("state", "pane")
      assert_equal [], @posts
    end
  end

  test "starts again, under a new session id, a start Claude never wrote a transcript for once it outlives the start timeout" do
    ringo do
      say
      @turns.clear
      get "/rfc/#{RFC}/session/state"
      assert_equal %w[starting %61], state.values_at("state", "pane")
      first = RfcSession.find_by!(rfc_id: RFC).session_id
      RfcSession.where(rfc_id: RFC).update_all(updated_at: (RfcSession::START_TIMEOUT + 1).seconds.ago)
      2.times do
        get "/rfc/#{RFC}/session/state"
        assert_equal [ "starting", nil ], state.values_at("state", "pane")
      end
      refute_equal first, RfcSession.find_by!(rfc_id: RFC).session_id
      say "too soon"
      assert_response :conflict

      @posts.clear
      say
      get "/rfc/#{RFC}/session/state"
      assert_equal %w[live %62], state.values_at("state", "pane")
      say "still there?"
      assert_equal [ "live", "%62" ], JSON.parse(response.body).values_at("state", "pane")
      assert_equal %w[/rfc-session/start /rfc-session/send], @posts
    end
  end

  test "shows a parked session as parked, with its transcript, stays parked when ringo cannot reopen it, and reopens it for one of two messages at once" do
    ringo do
      say
      say "first"
      @live = nil # ringo's five idle minutes
      get "/rfc/#{RFC}/session/state"
      assert_equal [ "parked", nil, 3, "❯ first" ], [ state["state"], state["pane"], state["turns"].size, state["lastScreen"] ]
      # ringo's capture landing after the park: the screen is written, updated_at is left alone.
      at = Time.utc(2026, 12, 1, 9)
      RfcSession.where(rfc_id: RFC).update_all(last_screen: nil, updated_at: at)
      get "/rfc/#{RFC}/session/state"
      assert_equal [ "❯ first", at ], [ state["lastScreen"], RfcSession.find_by!(rfc_id: RFC).updated_at ]
      [ [ 503, "tmux is down", 503, "tmux is down" ], [ 200, "{}", 502, "ringo answered without a pane" ] ].each do |code, body, status, said|
        @send = [ code, body ]
        say "lost"
        assert_equal [ status, said ], [ response.status, response.body ]
        get "/rfc/#{RFC}/session/state"
        assert_equal [ "parked", nil ], state.values_at("state", "pane")
      end
      # The second message arrives while ringo is still answering the first.
      second = nil
      @send = lambda do
        @send = nil
        second = assert_raises(RfcSession::Refusal) { RfcSession.find_by!(rfc_id: RFC).say("third") }
      end
      say "second"
      assert_equal [ 200, 409 ], [ response.status, second.status ]
      get "/rfc/#{RFC}/session/state"
      assert_equal %w[live %62], state.values_at("state", "pane")
      assert_equal 5, state["turns"].size

      stale = RfcSession.find_by!(rfc_id: RFC)
      @live = nil
      RfcSession.where(id: stale.id).update_all(state: "resuming", updated_at: Time.current)
      stale.sync
      assert_equal "resuming", RfcSession.find_by!(rfc_id: RFC).state
    end
  end

  test "refuses a message before a start, an oversized one, an unknown RFC, and one sent while another reopens the session" do
    ringo do
      say "hello"
      assert_response :conflict
      assert_equal "start the session first", response.body
      say
      say "x" * 5000
      assert_response :bad_request
      get "/rfc/0999-nope/session/state"
      assert_response :not_found
      RfcSession.find_by!(rfc_id: RFC).update!(state: "resuming")
      say "again"
      assert_response :conflict
    end
  end

  test "starts on a missing or empty text only: blank text is typed in and a non-string is refused" do
    ringo do
      say
      say ""
      assert_equal "%61", state["pane"]
      say "   "
      assert_response :ok
      assert_equal %w[/rfc-session/start /rfc-session/send], @posts
      post "/rfc/#{RFC}/session/messages", params: { text: false }.to_json, headers: { "CONTENT_TYPE" => "application/json" }
      assert_equal [ 400, "message is empty" ], [ response.status, response.body ]
    end
  end

  test "takes any non-empty pane ringo answers with, a blank one included" do
    @start = [ 200, { pane: "  " }.to_json ]
    ringo { say }
    assert_equal [ "starting", "  " ], state.values_at("state", "pane")
  end

  test "relays ringo's refusal in its own words, non-ASCII bytes included" do
    # `.b`: the ASCII-8BIT string Net::HTTP really hands back.
    [ [ "refused — busy\n".b, "refused — busy" ], [ "bad \xFF byte".b, "bad \uFFFD byte" ] ].each do |body, said|
      ringo_base { Fleet::Relay.stub(:get, ->(_url, timeout:) { ringo_response(503, body) }) { get "/rfc/#{RFC}/spawns" } }
      assert_equal [ 503, said ], [ response.status, response.body.dup.force_encoding(Encoding::UTF_8) ]
    end
  end

  test "refuses a start in a read-only preview" do
    original = Rails.configuration.x.preview.pr
    Rails.configuration.x.preview.pr = "160"
    ringo { say }
    assert_equal [ 403, "read-only preview: fleet controls are off" ], [ response.status, response.body ]
    assert_equal 0, RfcSession.count
  ensure
    Rails.configuration.x.preview.pr = original
  end

  test "answers a read that timed out with the time it was given, and a 2xx that is not JSON as a 502" do
    ringo_base do
      Net::HTTP.stub(:start, ->(*, **) { raise Net::ReadTimeout }) { get "/rfc/#{RFC}/spawns" }
      assert_equal [ 504, "ringo did not answer in 5s" ], [ response.status, response.body ]
      [ "<html>nginx</html>", "", nil ].each do |body|
        Fleet::Relay.stub(:get, ->(_url, timeout:) { ringo_response(200, body) }) { get "/rfc/#{RFC}/spawns" }
        assert_equal [ 502, "ringo's answer is not JSON" ], [ response.status, response.body ]
      end
      Fleet::Relay.stub(:get, ->(_url, timeout:) { ringo_response(200, "\uFEFF[]".b) }) { get "/rfc/#{RFC}/spawns" }
      assert_equal [ 200, "[]" ], [ response.status, response.body ]
    end
  end

  test "lists the RFC's refine and sunset runs, a finished one with its report" do
    @spawns = [ { mode: "refine", pane: "%42", state: "running" }, { mode: "sunset", pane: "%40", state: "done" } ]
    ringo { get "/rfc/#{RFC}/spawns" }
    assert_equal [ { "mode" => "refine", "pane" => "%42", "state" => "running" },
                   { "mode" => "sunset", "pane" => "%40", "state" => "done", "report" => "/rfc/#{RFC}/refinements" } ], state
    @spawns = { error: "not a list" }
    ringo { get "/rfc/#{RFC}/spawns" }
    assert_equal [ 502, "ringo's list of runs is not a list" ], [ response.status, response.body ]
  end

  test "draws the Session tab's shell, and the runs' mount on the Refinements tab too" do
    get "/rfc/#{RFC}/session"
    assert_response :ok
    assert_includes response.body, %(class="tab active" href="/rfc/#{RFC}/session" aria-current="page">Session</a>)
    assert_includes response.body, %(data-state-path="/rfc/#{RFC}/session/state" data-messages-path="/rfc/#{RFC}/session/messages")
    get "/rfc/#{RFC}/refinements"
    assert_includes response.body, %(data-spawns-path="/rfc/#{RFC}/spawns")
    assert_not_includes response.body, "data-state-path"
  end
end
