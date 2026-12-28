# What `/log` says about one action: a sentence, what it acted on (a link when
# there is a page for it) and what was said. app/helpers/logs-helper.ts twin.
module LogsHelper
  ActionDescription = Struct.new(:verb, :subject, :quote, keyword_init: true)
  Subject = Struct.new(:label, :href)

  FLEET_CONTROL_VERBS = {
    "merge-pr" => "Merged",
    "spawnloop/dismiss" => "Dismissed a spawn for",
    "spawnloop/dismiss-failed" => "Dismissed the failed spawns",
    "spawnloop/config" => "Changed the spawn loop's settings",
    "spawnloop/skip" => "Skipped in the spawn loop",
    "spawnloop/spawn-now" => "Spawned a worker now",
    "ci-fixer/spawn" => "Spawned the CI fixer",
    "reviewer/assign" => "Assigned a reviewer to",
    "worker/spawn" => "Spawned a worker for",
    "broadcast" => "Broadcast a message to every agent",
    "drain" => "Toggled drain on the fleet",
    "drain-one" => "Drained",
    "poke-stalled" => "Poked the stalled agents",
    "cancel-cleanup" => "Cancelled a cleanup",
    "ask/answer" => "Answered an agent's question",
    "reviewer/config" => "Changed the loop's models",
    "reviewer/drain-codex" => "Drained the Codex reviewers",
    "reviewer/drain-claude" => "Drained the Claude reviewers",
    "pause" => "Toggled the spawn loop's pause",
    "refresh-usage" => "Refreshed usage",
    "agent/setup" => "Set up the agent",
    "claude-status" => "Rechecked status.claude.com",
    "github-status" => "Rechecked githubstatus.com",
    "codex-status" => "Rechecked status.openai.com",
    "spawnloop/rfc-batch-spawn" => "Spawned a batch worker for",
    "spawnloop/rfc-refine" => "Started a refine of",
    "spawnloop/dashboard-spawn" => "Spawned a worker from the dashboard",
    "spawnloop/story-spawn" => "Spawned a worker for",
    "external-review/start" => "Started a review of",
    "api/pr-trust" => "Trusted",
    "external-review/forward" => "Forwarded a review of",
    "release/start" => "Started a release",
    "release/tag" => "Tagged a release by hand",
    "release/resume" => "Resumed a release run"
  }.freeze

  # One logged action in words; an action with no sentence yet reads as its
  # controller#action.
  def describe_action(row)
    p = row.params || {}
    id = log_text(p["id"])
    case "#{row.controller}##{row.action.underscore}"
    when "fleet#message" then ActionDescription.new(verb: "Sent a message to", subject: log_pane(id), quote: log_said(p, "text"))
    when "fleet#keys" then ActionDescription.new(verb: "Pressed #{log_pressed(p["keys"]) || "keys"} in", subject: log_pane(id))
    when "fleet#control" then log_fleet_control(p)
    when "rfc_sessions#create"
      # The same POST with no text starts the session.
      quote = log_said(p, "text")
      ActionDescription.new(verb: quote ? "Messaged the session for" : "Started the session for", subject: log_rfc(id), quote: quote)
    when "rfc_pages#move" then ActionDescription.new(verb: "Moved to #{log_said(p, "status") || "a new status"}:", subject: log_rfc(id), quote: log_said(p, "reason"))
    when "rfc_pages#priority"
      priority = log_said(p, "priority")
      ActionDescription.new(verb: priority && priority != "clear" ? "Set priority P#{priority} on" : "Cleared the priority of", subject: log_rfc(id))
    when "rfc_pages#ready_drafts" then ActionDescription.new(verb: "Marked every draft ready in", subject: log_rfc(id))
    when "story_pages#mark_ready" then ActionDescription.new(verb: "Marked ready:", subject: log_story(id))
    when "story_pages#back_to_draft" then ActionDescription.new(verb: "Sent back to draft:", subject: log_story(id))
    when "story_pages#top_queue" then ActionDescription.new(verb: "Moved to the top of the queue:", subject: log_story(id))
    when "story_pages#block_story" then ActionDescription.new(verb: "Blocked", subject: log_story(id), quote: log_said(p, "reason"))
    when "story_pages#close_story" then ActionDescription.new(verb: "Closed", subject: log_story(id), quote: log_said(p, "reason"))
    when "story_pages#release_claim" then ActionDescription.new(verb: "Released the claim on", subject: log_story(id))
    when "repo_settings#update"
      repo = [ log_text(p["owner"]), log_text(p["repo"]) ].reject(&:empty?).join("/")
      ActionDescription.new(verb: "Changed the settings of", subject: repo.empty? ? nil : Subject.new(repo, "/#{repo}/settings"))
    when "push_tests#deliver" then ActionDescription.new(verb: "Sent a test push notification")
    when "release_subscriptions#create" then ActionDescription.new(verb: "Turned on release notifications in a browser")
    when "release_subscriptions#destroy" then ActionDescription.new(verb: "Turned off release notifications in a browser")
    when "mail_tests#deliver" then ActionDescription.new(verb: "Sent a test email")
    when "mail_tests#enqueue" then ActionDescription.new(verb: "Enqueued a job that fails, to test the failure mail")
    else ActionDescription.new(verb: "#{row.controller}##{row.action}", quote: log_said(p, "text", "message", "reason"))
    end
  end

  def action_succeeded?(status)
    !status.nil? && status < 400
  end

  # "Today", "Yesterday", or "Tuesday, 8 December", in UTC.
  def action_day(at, now = Time.now.utc)
    days = (now.utc.to_date - at.utc.to_date).to_i
    return "Today" if days.zero?
    return "Yesterday" if days == 1

    at.utc.strftime(at.utc.year == now.utc.year ? "%A, %-d %B" : "%A, %-d %B %Y")
  end

  # "just now", "4m ago", "3h ago", "2d ago".
  def action_ago(at, now = Time.now.utc)
    seconds = [ (now - at).floor, 0 ].max
    return "just now" if seconds < 60
    return "#{seconds / 60}m ago" if seconds < 3600
    return "#{seconds / 3600}h ago" if seconds < 86_400

    "#{seconds / 86_400}d ago"
  end

  private

  def log_text(value) = value.is_a?(String) ? value.strip : ""

  def log_said(params, *keys)
    keys.map { |key| log_text(params[key]) }.find(&:present?)
  end

  # The keys a fleet#keys request pressed: always an array, joined.
  def log_pressed(keys)
    Array(keys).map { |key| log_text(key) }.reject(&:empty?).join(" ").presence
  end

  def log_story(id) = id.empty? ? nil : Subject.new(id, "/story/#{ERB::Util.url_encode(id)}")
  def log_rfc(id) = id.empty? ? nil : Subject.new("RFC #{id}", "/rfc/#{ERB::Util.url_encode(id)}")
  def log_pane(id) = id.empty? ? nil : Subject.new("pane %#{id}", "/panes/#{ERB::Util.url_encode(id)}")

  def log_pull_request(params)
    pr = params["pr"].is_a?(Integer) ? params["pr"].to_s : log_text(params["pr"])
    return nil if pr.empty?

    repo = log_text(params["repo"])
    Subject.new(repo.present? ? "#{repo}##{pr.sub(/\A.*#/, "")}" : (pr.include?("#") ? pr : "##{pr}"), nil)
  end

  def log_fleet_control(params)
    path = log_text(params["path"])
    verb = FLEET_CONTROL_VERBS.fetch(path) { "Pressed “#{path.presence || "a fleet control"}”" }
    verb = "Started a sunset of" if path == "spawnloop/rfc-refine" && log_text(params["mode"]) == "sunset"
    verb = "Broadcast a message to the CI-red agents" if path == "broadcast" && log_text(params["target"]).present? && log_text(params["target"]) != "all"
    version = log_text(params["version"])
    # `id` is a story only for story-spawn; elsewhere it is ringo's own id
    # (a question, a review item) and names nothing with a page here.
    branch = log_text(params["branch"])
    owner_repo = [ log_text(params["owner"]), log_text(params["repo"]) ]
    subject = log_rfc(log_text(params["slug"])) || log_pull_request(params) ||
              (path == "spawnloop/story-spawn" ? log_story(log_text(params["id"])) : nil) ||
              log_pane(log_text(params["pane"]).delete_prefix("%")) ||
              (owner_repo.all?(&:present?) ? Subject.new(owner_repo.join("/"), nil) : nil) ||
              (branch.present? ? Subject.new(branch, nil) : nil) ||
              (log_text(params["agent"]).present? ? Subject.new(log_text(params["agent"]), nil) : nil) ||
              (path == "agent/setup" && log_text(params["name"]).present? ? Subject.new(log_text(params["name"]), nil) : nil) ||
              (version.present? ? Subject.new(version, "/releases/#{ERB::Util.url_encode(version)}") : nil)
    ActionDescription.new(verb: verb, subject: subject, quote: log_said(params, "text", "message", "answer", "note", "focus"))
  end
end
