# An RFC's discussion with an agent, one per RFC (the Session tab). trailmap
# owns the Claude session id; ringo owns the tmux pane, parks it after five
# idle minutes and resumes it with `claude --resume <session_id>` on the next
# message. `state` is what the tab shows: `starting` until Claude has written
# a transcript, `live` while ringo has a pane, `parked` once it closed it, and
# `resuming` while a message waits on ringo to bring the pane back.
class RfcSession < ApplicationRecord
  STATES = %w[starting live parked resuming].freeze
  # ringo waits up to 90s for a resumed session's prompt before it types.
  SEND_TIMEOUT = 120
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

  validates :rfc_id, presence: true, uniqueness: true
  validates :session_id, presence: true
  validates :state, inclusion: { in: STATES }

  # ringo's answer to `path` as JSON; `body` makes it a POST.
  def self.ask_ringo(path, body = nil, timeout: READ_TIMEOUT)
    base = Setting.ringo_base or raise Refusal.new("no ringo origin is configured", 503)
    response = if body.nil?
      Fleet::Relay.get("#{base}/#{path}", timeout: timeout)
    else
      Fleet::Relay.post("#{base}/#{path}", body: body.to_json, content_type: "application/json", timeout: timeout)
    end
    return JSON.parse(response.body) if response.is_a?(Net::HTTPSuccess)
    raise Refusal.new(response.body.to_s.strip.presence || "ringo answered #{response.code}", response.code.to_i)
  end

  # The turns in ringo's transcript: Claude Code's `user` and `assistant`
  # records that carry text and are not `isMeta`.
  def self.turns(records)
    Array(records).filter_map do |record|
      next unless record.is_a?(Hash) && %w[user assistant].include?(record["type"]) && record["isMeta"] != true
      content = record.dig("message", "content")
      parts = content.is_a?(String) ? [ content ] : []
      Array(content.is_a?(Array) ? content : nil).each do |block|
        parts << block["text"] if block.is_a?(Hash) && block["type"] == "text" && block["text"].is_a?(String)
      end
      text = parts.join("\n\n").strip
      { role: record["type"], text: text } unless text.empty? || text.match?(LOCAL_COMMAND)
    end
  end

  # The RFC's session, started. The row, with its UUID, is saved BEFORE ringo
  # is asked: a start that fails is retried under the same id.
  def self.start(rfc_id)
    session = find_by(rfc_id: rfc_id) || create!(rfc_id: rfc_id, session_id: SecureRandom.uuid)
    if session.state == "starting" && session.pane.nil?
      started = ask_ringo("rfc-session/start", session.ids)
      session.update!(pane: started["pane"], last_dialog_at: Time.current)
    end
    session
  end

  # Type `text` into the session. ringo resumes a parked one first and answers
  # only once its prompt is back, so the row says `resuming` for that long.
  def say(text)
    sync
    raise Refusal.new("the session is still starting", 409) if state == "starting"
    update!(state: "resuming") unless state == "live"
    sent = self.class.ask_ringo("rfc-session/send", ids.merge(text: text), timeout: SEND_TIMEOUT)
    update!(pane: sent["pane"], state: "live", last_dialog_at: Time.current)
  rescue Refusal, Fleet::Relay::Failure
    update!(state: "parked", pane: nil) if state == "resuming"
    raise
  end

  # Bring the row in step with ringo, and answer the transcript's turns.
  def sync
    query = "slug=#{ERB::Util.url_encode(rfc_id)}"
    status = self.class.ask_ringo("rfc-session/status?#{query}")
    turns = begin
      self.class.turns(self.class.ask_ringo("rfc-session/transcript?#{query}&sessionId=#{session_id}"))
    rescue Refusal => e
      # No transcript yet: Claude has not started writing one.
      raise unless e.status == 404
    end
    live = status["state"] == "live" && status["sessionId"] == session_id
    # A `resuming` that outlived its send is one whose request died.
    sending = state == "resuming" && Time.current - updated_at < SEND_TIMEOUT
    to = state
    if live then to = turns.nil? && state == "starting" ? "starting" : "live"
    elsif !sending && state != "starting" then to = "parked"
    end
    update!(state: to, pane: live ? status["pane"] : (sending ? pane : nil))
    turns || []
  end

  def ids = { slug: rfc_id, sessionId: session_id }
end
