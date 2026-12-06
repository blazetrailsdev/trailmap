# An RFC's discussion with an agent, one per RFC (the Session tab). trailmap
# owns the Claude session id; ringo owns the tmux pane, parks it after five
# idle minutes and resumes it with `claude --resume <session_id>` on the next
# message. `state` is what the tab shows: `starting` until Claude has written
# a transcript (started again under a new id if it has not after START_TIMEOUT), `live` while ringo has a pane, `parked` once it closed it, and
# `resuming` while a message waits on ringo to bring the pane back.
class RfcSession < ApplicationRecord
  STATES = %w[starting live parked resuming].freeze
  # ringo waits up to 90s for a resumed session's prompt before it types.
  SEND_TIMEOUT = 120
  # A start Claude has not written a transcript for by then is not coming up.
  # The row goes back to an unstarted `starting` under a new session id: ringo
  # reuses a live pane for the old id, and `--resume` has no transcript to load.
  START_TIMEOUT = 180
  READ_TIMEOUT = 5
  # What Claude Code records for a slash command (ringo's `/exit` when it parks).
  LOCAL_COMMAND = /\A<(command-name|command-message|local-command-stdout)>/

  # ringo's own refusal, or trailmap's on its behalf.
  class Refusal < StandardError
    attr_reader :status

    def initialize(message, status)
      @status = status
      super(message)
    end
  end

  validates :rfc_id, presence: true
  validates :session_id, presence: true
  validates :state, inclusion: { in: STATES }

  # What JavaScript's `String#trim` strips, so both apps keep and drop the same
  # text: `String#strip` leaves NBSP and U+FEFF and takes NUL.
  JS_SPACE = "\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF".freeze
  TRIM = /\A[#{JS_SPACE}]+|[#{JS_SPACE}]+\z/

  def self.trim(text) = text.gsub(TRIM, "")

  # ringo's answer to `path` as JSON; `body` makes it a POST.
  def self.ask_ringo(path, body = nil, timeout: READ_TIMEOUT)
    base = Setting.ringo_base or raise Refusal.new("no ringo origin is configured", 503)
    response = if body.nil?
      Fleet::Relay.get("#{base}/#{path}", timeout: timeout)
    else
      Fleet::Relay.post("#{base}/#{path}", body: body.to_json, content_type: "application/json", timeout: timeout)
    end
    # Net::HTTP hands the body back as ASCII-8BIT; read it as `fetch`'s `text()`
    # does: UTF-8, invalid bytes replaced, a leading BOM dropped.
    text = response.body.to_s.dup.force_encoding(Encoding::UTF_8).scrub.delete_prefix("\uFEFF")
    raise Refusal.new(trim(text).presence || "ringo answered #{response.code}", response.code.to_i) unless response.is_a?(Net::HTTPSuccess)
    JSON.parse(text)
  rescue JSON::ParserError
    raise Refusal.new("ringo's answer is not JSON", 502)
  end

  # The turns in ringo's transcript: Claude Code's `user` and `assistant`
  # records that carry text and are not `isMeta`.
  def self.turns(records)
    Array(records).filter_map do |record|
      next unless record.is_a?(Hash) && %w[user assistant].include?(record["type"]) && record["isMeta"] != true
      content = record.dig("message", "content")
      parts = content.is_a?(String) ? [ content ] : []
      (content.is_a?(Array) ? content : []).each do |block|
        parts << block["text"] if block.is_a?(Hash) && block["type"] == "text" && block["text"].is_a?(String)
      end
      text = trim(parts.join("\n\n"))
      { role: record["type"], text: text } unless text.empty? || text.match?(LOCAL_COMMAND)
    end
  end

  # The pane ringo answered a start or a send with; an answer without one is
  # ringo's failure, not a pane.
  def self.pane_in(answer)
    pane = answer.is_a?(Hash) ? answer["pane"] : nil
    raise Refusal.new("ringo answered without a pane", 502) unless pane.is_a?(String) && !pane.empty?
    pane
  end

  # The RFC's session, started. The row, with its UUID, is saved BEFORE ringo
  # is asked: a start that fails is retried under the same id.
  def self.start(rfc_id)
    existing = find_by(rfc_id: rfc_id)
    session = existing || create_or_find_by!(rfc_id: rfc_id) { |row| row.session_id = SecureRandom.uuid }
    # Claude refuses a second `--session-id` for an id it has a transcript of: an existing row reads ringo's word first.
    session.sync if existing && session.state == "starting" && session.pane.nil?
    if session.state == "starting" && session.pane.nil?
      pane = pane_in(ask_ringo("rfc-session/start", session.ids))
      session.update!(pane: pane, last_dialog_at: Time.current)
    end
    session
  end

  # Type `text` into the session. ringo resumes a parked one first and answers
  # only once its prompt is back, so the row says `resuming` for that long.
  def say(text)
    sync
    raise Refusal.new("the session is still starting", 409) if state == "starting"
    # One send reopens a session: the claim is a single UPDATE, so of two messages at once the second is refused.
    mine = self.class.where(id: id)
    reopening = state != "live"
    claimed = !reopening || mine.where(state: "parked").update_all(state: "resuming", updated_at: Time.current) == 1
    raise Refusal.new("an earlier message is still reopening the session", 409) unless claimed
    begin
      pane = self.class.pane_in(self.class.ask_ringo("rfc-session/send", ids.merge(text: text), timeout: SEND_TIMEOUT))
      mine.update_all(pane: pane, state: "live", last_dialog_at: Time.current, updated_at: Time.current)
    rescue StandardError
      mine.where(state: "resuming").update_all(state: "parked", pane: nil) if reopening
      raise
    ensure
      reload
    end
  end

  # Bring the row in step with ringo, and answer the transcript's turns.
  def sync
    query = "slug=#{ERB::Util.url_encode(rfc_id)}"
    status = self.class.ask_ringo("rfc-session/status?#{query}")
    status = {} unless status.is_a?(Hash)
    turns = begin
      self.class.turns(self.class.ask_ringo("rfc-session/transcript?#{query}&sessionId=#{session_id}"))
    rescue Refusal => e
      # No transcript yet: Claude has not started writing one.
      raise unless e.status == 404
    end
    live = status["state"] == "live" && status["sessionId"] == session_id && status["pane"].is_a?(String)
    # A `resuming` that outlived its send is one whose request died.
    sending = state == "resuming" && Time.current - updated_at < SEND_TIMEOUT
    # A `starting` that outlived its start without a transcript is one Claude never came up for.
    stalled = state == "starting" && pane && turns.nil? && Time.current - updated_at >= START_TIMEOUT
    if stalled
      self.class.where(id: id, state: "starting", session_id: session_id)
        .update_all(session_id: SecureRandom.uuid, pane: nil, last_screen: nil, updated_at: Time.current)
      reload
      return []
    end
    to = if sending then "resuming"
    # A pane with no transcript is not a session yet: a start stays `starting` on it.
    elsif live then turns.nil? && state == "starting" ? "starting" : "live"
    # A transcript means Claude came up: a start nobody saw live is parked, so the next message resumes it.
    elsif state != "starting" || !turns.nil? then "parked"
    else state
    end
    at = live ? status["pane"] : (sending ? pane : nil)
    # Written only over the state this was read in: a send that claimed the row meanwhile wins.
    # ringo's capture of the pane from just before it parked, kept here so a ringo restart does not lose it.
    own_screen = status["sessionId"] == session_id && status["lastScreen"].is_a?(String) && !status["lastScreen"].empty?
    screen = !live && own_screen ? status["lastScreen"] : last_screen
    if to != state || at != pane || screen != last_screen
      # A screen alone leaves updated_at, which the send and start timeouts measure from.
      moved = to != state || at != pane
      self.class.where(id: id, state: state).update_all(state: to, pane: at, last_screen: screen, **(moved ? { updated_at: Time.current } : {}))
      reload
    end
    turns || []
  end

  def ids = { slug: rfc_id, sessionId: session_id }
end
