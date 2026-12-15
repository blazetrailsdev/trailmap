# The fleet pages' lines to ringo, all through trailmap: ringo is another
# origin behind the same SSO, so the page talks to trailmap and trailmap
# talks to ringo over the private network.
class FleetController < ApplicationController
  CONTROL_TIMEOUT = 30
  SCREEN_TIMEOUT = 1.5
  REVIEWERS_TIMEOUT = 5
  MESSAGE_TIMEOUT = 5

  before_action :refuse_in_preview, only: %i[control message keys]
  before_action :require_ringo, except: %i[control message stories]

  # A PR ref as the tasks database writes `stories.pr`: `repo#N`.
  PR_REF = /\A[A-Za-z0-9_.-]+#[0-9]{1,10}\z/

  # `GET /fleet/socket`, a WebSocket handshake. The handshake must name this
  # site as its origin, as Action Cable requires of its own.
  def socket
    return render plain: "Page not found", status: :not_found if request.origin.nil? || request.origin != request.base_url
    unless request.env["rack.hijack"] && Fleet::SocketRelay.websocket?(request.env)
      return render plain: "This endpoint speaks WebSocket only", status: :upgrade_required
    end
    Fleet::SocketRelay.new(request.env, "#{@base}/events").start
    head :ok
  end

  # `POST /fleet/control/<ringo path>`: forward one control. Forgery
  # protection sees that it came from this page.
  def control
    path = params[:path].to_s
    return render plain: "Not a fleet control", status: :not_found unless Fleet::CONTROLS.include?(path)
    return unless require_ringo
    query = ""
    if path == "agent/setup"
      name = request.query_parameters[:name]
      query = Fleet.agent_setup_query(name.is_a?(String) ? name : "")
      return render plain: "name is required", status: :bad_request if query.empty?
    end
    response = Fleet::Relay.post("#{@base}/#{path}#{query}", body: request.raw_post, content_type: request.content_type,
                                 timeout: CONTROL_TIMEOUT)
    render plain: response.body, status: response.code.to_i
  rescue Fleet::Relay::Failure => e
    render plain: e.plain, status: e.status
  end

  # `POST /fleet/pane/<n>/send` with `{"text": "..."}`: type one line into a
  # live pane through ringo's `/pane/<n>/send`. The ringo path carries the
  # pane id, so it is built here from a checked id rather than listed in
  # `Fleet::CONTROLS`; forgery protection covers it as it covers `control`.
  def message
    id = params[:id].to_s
    return render plain: "Not a pane id", status: :bad_request unless Fleet.pane_id?(id)
    text = params[:text]
    problem = Fleet.pane_message_problem(text.is_a?(String) ? text : "")
    return render plain: problem, status: :bad_request if problem
    relay_to_pane(id, "send", { text: text })
  end

  # `POST /fleet/pane/<n>/keys` with `{ "keys": [...] }`: named keys pressed in a pane.
  def keys
    id = params[:id].to_s
    return render plain: "Not a pane id", status: :bad_request unless Fleet.pane_id?(id)
    keys = params[:keys]
    problem = Fleet.pane_keys_problem(keys)
    return render plain: problem, status: :bad_request if problem
    relay_to_pane(id, "keys", { keys: keys })
  end

  # `GET /fleet/reviewers`: ringo's `/reviewer/list`, unchanged.
  def reviewers
    relay_read("reviewer/list")
  end

  def read
    name = params[:name].to_s
    return render plain: "Not a fleet read", status: :not_found unless Fleet::READS.key?(name)
    if Fleet::REPO_READS.include?(name)
      query = Fleet.repo_query(params[:repo].to_s)
      return render plain: "repo is required", status: :bad_request if query.empty?
      return relay_read(Fleet::READS[name] + query)
    end
    if name == "external-review"
      query = Fleet.external_review_query(params[:repo].to_s, params[:pr].to_s)
      return render plain: "repo and pr are required", status: :bad_request if query.empty?
      return relay_read(Fleet::READS[name] + query)
    end
    agent = params[:agent].to_s
    relay_read(Fleet::READS[name] + (name == "drain-status" && agent.match?(/\A[a-z]+\z/) ? "?agent=#{agent}" : ""))
  end

  # `GET /fleet/stories`: `?pr[]=repo%23N` or `?story[]=<id>` to their stories
  # (one map, keyed by ref or id), or `?q=` for the palette's search.
  def stories
    no_store
    if params.key?(:q)
      phrase = Search.phrase(params[:q])
      return render json: phrase.nil? ? [] : FleetStories.matching(phrase)
    end
    refs = list_param(:pr)
    ids = list_param(:story)
    if refs.size + ids.size > FleetStories::MAX_REFS
      return render plain: "at most #{FleetStories::MAX_REFS} refs per request", status: :bad_request
    end
    bad = refs.find { |ref| !ref.match?(PR_REF) }
    return render plain: "not a PR ref: #{bad}", status: :bad_request if bad
    answer = FleetStories.for_prs(refs)
    FleetStories.for_ids(ids).each { |id, story| answer[id] = story ? [ story ] : [] }
    render json: answer
  end

  # `GET /fleet/pane/<n>/screen[?have=<hash>]`
  def screen
    id = params[:id].to_s
    return render plain: "Not a pane id", status: :bad_request unless Fleet.pane_id?(id)
    have = params[:have].to_s
    return render plain: "Not a screen hash", status: :bad_request unless Fleet.screen_hash?(have)
    no_store
    query = have.empty? ? "" : "?have=#{ERB::Util.url_encode(have)}"
    response = Fleet::Relay.get("#{@base}/pane/#{id}/screen#{query}", timeout: SCREEN_TIMEOUT)
    if response.is_a?(Net::HTTPSuccess)
      render json: response.body
    elsif pane_gone?(response.body)
      # The contract is 200 for a gone pane, whatever status ringo used.
      render json: { exists: false }
    else
      render plain: response.body, status: response.code.to_i
    end
  rescue Fleet::Relay::Failure => e
    render plain: e.plain, status: e.status
  end

  private

  # POST `body` to ringo's `/pane/<id>/<action>`; 204 stays 204, the rest is ringo's text.
  def relay_to_pane(id, action, body)
    return unless require_ringo
    response = Fleet::Relay.post("#{@base}/pane/#{id}/#{action}", body: body.to_json,
                                 content_type: "application/json", timeout: MESSAGE_TIMEOUT)
    return head :no_content if response.code == "204"
    render plain: response.body, status: response.code.to_i
  rescue Fleet::Relay::Failure => e
    render plain: e.plain, status: e.status
  end

  # A preview reads ringo through the GET-only `ringo-readonly` proxy
  # (docs/deploy.md), which refuses these POSTs on its own; this says why
  # before a request is made of it, rather than relaying nginx's 403.
  def refuse_in_preview
    render plain: "read-only preview: fleet controls are off", status: :forbidden if helpers.preview_pr
  end

  def require_ringo
    @base = Setting.ringo_base
    return true if @base
    render plain: "no ringo origin is configured", status: :service_unavailable
    false
  end

  def relay_read(path)
    no_store
    response = Fleet::Relay.get("#{@base}/#{path}", timeout: REVIEWERS_TIMEOUT)
    if response.is_a?(Net::HTTPSuccess)
      render json: response.body
    else
      render plain: response.body, status: response.code.to_i
    end
  rescue Fleet::Relay::Failure => e
    render plain: e.plain, status: e.status
  end

  def list_param(name)
    Array(params[name]).select { |v| v.is_a?(String) && !v.empty? }.uniq
  end

  def pane_gone?(text)
    body = JSON.parse(text.to_s)
    body.is_a?(Hash) && body["exists"] == false
  rescue JSON::ParserError
    false
  end
end
