require "test_helper"

class LogsHelperTest < ActionView::TestCase
  Row = Struct.new(:controller, :action, :params)

  def row(controller, action, params = {}) = Row.new(controller, action, params)

  test "says what a message to a pane was, and links the pane" do
    d = describe_action(row("fleet", "message", { "id" => "42", "text" => " rebase " }))
    assert_equal [ "Sent a message to", "pane %42", "/panes/42", "rebase" ], [ d.verb, d.subject.label, d.subject.href, d.quote ]
  end

  test "says what an RFC session message was, and links the RFC" do
    d = describe_action(row("rfc_sessions", "create", { "id" => "0061-ci", "text" => "hi" }))
    assert_equal [ "Messaged the session for", "RFC 0061-ci", "/rfc/0061-ci", "hi" ], [ d.verb, d.subject.label, d.subject.href, d.quote ]
  end

  test "reads trails' camelCase and Rails' snake_case action names alike" do
    [ "topQueue", "top_queue" ].each do |action|
      d = describe_action(row("story_pages", action, { "id" => "s1" }))
      assert_equal [ "Moved to the top of the queue:", "/story/s1", nil ], [ d.verb, d.subject.href, d.quote ]
    end
  end

  test "says which way release notifications were switched" do
    assert_equal "Turned on release notifications in a browser", describe_action(row("release_subscriptions", "create")).verb
    assert_equal "Turned off release notifications in a browser", describe_action(row("release_subscriptions", "destroy")).verb
  end

  test "names the keys pressed, which arrive as an array" do
    assert_equal "Pressed Enter in", describe_action(row("fleet", "keys", { "id" => "3", "keys" => [ "Enter" ] })).verb
    assert_equal "Pressed C-c Enter in", describe_action(row("fleet", "keys", { "id" => "3", "keys" => [ "C-c", "Enter" ] })).verb
  end

  test "tells a session start from a message" do
    d = describe_action(row("rfc_sessions", "create", { "id" => "r" }))
    assert_equal [ "Started the session for", "/rfc/r", nil ], [ d.verb, d.subject.href, d.quote ]
  end

  test "names a broadcast's audience, a dismissed branch, and a review's PR before its id" do
    assert_equal "Broadcast a message to every agent", describe_action(row("fleet", "control", { "path" => "broadcast", "target" => "all" })).verb
    assert_equal "Broadcast a message to the CI-red agents", describe_action(row("fleet", "control", { "path" => "broadcast", "target" => "ci-red" })).verb
    assert_equal "fix-x", describe_action(row("fleet", "control", { "path" => "spawnloop/dismiss", "branch" => "fix-x" })).subject.label
    assert_equal "trails#7", describe_action(row("fleet", "control", { "path" => "external-review/forward", "repo" => "trails", "pr" => 7, "id" => "a" })).subject.label
  end

  test "links a story only for story-spawn, never ringo's own ids" do
    d = describe_action(row("fleet", "control", { "path" => "ask/answer", "id" => "q7", "answer" => "yes" }))
    assert_equal [ "Answered an agent's question", nil, "yes" ], [ d.verb, d.subject, d.quote ]
    assert_equal "/story/s1", describe_action(row("fleet", "control", { "path" => "spawnloop/story-spawn", "id" => "s1" })).subject.href
  end

  test "names a cleanup's pane, the CI fixer's repo, and quotes a review's focus" do
    assert_equal "/panes/12", describe_action(row("fleet", "control", { "path" => "cancel-cleanup", "pane" => "%12" })).subject.href
    assert_equal "blazetrailsdev/trails", describe_action(row("fleet", "control", { "path" => "ci-fixer/spawn", "owner" => "blazetrailsdev", "repo" => "trails" })).subject.label
    assert_equal "check the migrations", describe_action(row("fleet", "control", { "path" => "external-review/start", "repo" => "trails", "pr" => 9, "focus" => "check the migrations" })).quote
  end

  test "quotes a block's reason" do
    assert_equal "waiting", describe_action(row("story_pages", "block_story", { "id" => "s1", "reason" => "waiting" })).quote
  end

  test "names a priority, and a cleared one" do
    assert_equal "Set priority P2 on", describe_action(row("rfc_pages", "priority", { "id" => "r", "priority" => "2" })).verb
    assert_equal "Cleared the priority of", describe_action(row("rfc_pages", "priority", { "id" => "r", "priority" => "clear" })).verb
  end

  test "names a fleet control and its subject, and tells a sunset from a refine" do
    assert_equal "Started a refine of", describe_action(row("fleet", "control", { "path" => "spawnloop/rfc-refine", "slug" => "r", "mode" => "refine" })).verb
    assert_equal "Started a sunset of", describe_action(row("fleet", "control", { "path" => "spawnloop/rfc-refine", "slug" => "r", "mode" => "sunset" })).verb
    assert_equal "trails#12", describe_action(row("fleet", "control", { "path" => "merge-pr", "repo" => "trails", "pr" => 12 })).subject.label
    assert_equal "hello", describe_action(row("fleet", "control", { "path" => "broadcast", "text" => "hello" })).quote
    assert_equal "Pressed “something-new”", describe_action(row("fleet", "control", { "path" => "something-new" })).verb
  end

  test "names the agent a setup was for, and the status page a recheck read" do
    setup = describe_action(row("fleet", "control", { "path" => "agent/setup", "name" => "conductor" }))
    assert_equal "Set up the agent", setup.verb
    assert_equal "conductor", setup.subject.label
    assert_equal "Rechecked githubstatus.com", describe_action(row("fleet", "control", { "path" => "github-status" })).verb
    assert_equal "Rechecked status.claude.com", describe_action(row("fleet", "control", { "path" => "claude-status" })).verb
    assert_equal "Rechecked status.openai.com", describe_action(row("fleet", "control", { "path" => "codex-status" })).verb
  end

  test "falls back to controller#action for an action with no sentence" do
    d = describe_action(row("widgets", "frob", { "text" => "x" }))
    assert_equal [ "widgets#frob", nil, "x" ], [ d.verb, d.subject, d.quote ]
  end

  test "action_succeeded? is a 2xx or a 3xx" do
    assert_equal [ true, true, false, false, false ], [ 200, 303, 409, 502, nil ].map { |s| action_succeeded?(s) }
  end

  test "heads a day as Today, Yesterday, or its date, and says how long ago" do
    now = Time.utc(2026, 12, 10, 12)
    assert_equal "Today", action_day(Time.utc(2026, 12, 10, 1), now)
    assert_equal "Yesterday", action_day(Time.utc(2026, 12, 9, 23), now)
    assert_equal "Tuesday, 8 December", action_day(Time.utc(2026, 12, 8, 10), now)
    assert_equal "Monday, 8 December 2025", action_day(Time.utc(2025, 12, 8, 10), now)
    assert_equal [ "just now", "4m ago", "3h ago", "2d ago" ],
                 [ Time.utc(2026, 12, 10, 11, 59, 30), Time.utc(2026, 12, 10, 11, 56), Time.utc(2026, 12, 10, 9), Time.utc(2026, 12, 8, 12) ].map { |at| action_ago(at, now) }
  end
end
