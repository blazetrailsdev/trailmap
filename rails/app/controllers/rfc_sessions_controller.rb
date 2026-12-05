# The RFC page's Session tab, behind its script: the discussion's state and
# turns, the message its prompt sends, and the refine and sunset runs ringo has in flight
# for the RFC. JSON for `rfc-session.js`; the page is `RfcPagesController#discussion`.
class RfcSessionsController < ApplicationController
  before_action :refuse_in_preview, only: :create
  before_action :require_rfc
  before_action :no_store

  rescue_from(RfcSession::Refusal) { |e| render plain: e.message, status: e.status }
  rescue_from(Fleet::Relay::Failure) { |e| render plain: e.plain, status: e.status }

  # `GET /rfc/<id>/session/state` — `none` before a start.
  def show
    rfc_session = RfcSession.find_by(rfc_id: @id)
    render json: state(rfc_session, rfc_session ? rfc_session.sync : [])
  end

  # `POST /rfc/<id>/session/messages` — with no `text`, start the session;
  # with one, type it in, resuming a parked session first.
  def create
    text = params[:text]
    return render json: state(RfcSession.start(@id), []) if text.nil? || text == ""
    problem = Fleet.pane_message_problem(text.is_a?(String) ? text : "")
    return render plain: problem, status: :bad_request if problem
    rfc_session = RfcSession.find_by(rfc_id: @id)
    return render plain: "start the session first", status: :conflict if rfc_session.nil?
    rfc_session.say(text)
    render json: state(rfc_session, [])
  end

  # `GET /rfc/<id>/spawns` — ringo's `/api/rfc-spawns`. A finished run links
  # the Refinements tab, where its report lands.
  def spawns
    runs = RfcSession.ask_ringo("api/rfc-spawns?slug=#{ERB::Util.url_encode(@id)}")
    raise RfcSession::Refusal.new("ringo's list of runs is not a list", 502) unless runs.is_a?(Array)
    done = ->(run) { run.is_a?(Hash) && run["state"] == "done" }
    render json: runs.map { |run| done[run] ? run.merge("report" => rfc_refinements_path(@id)) : run }
  end

  private

  def require_rfc
    @id = params[:id].to_s
    render plain: "No such RFC", status: :not_found unless Rfc.exists?(id: @id)
  end

  def refuse_in_preview
    render plain: "read-only preview: fleet controls are off", status: :forbidden if helpers.preview_pr
  end

  def state(rfc_session, turns)
    return { state: "none", pane: nil, sessionId: nil, lastDialogAt: nil, lastScreen: nil, turns: turns } if rfc_session.nil?
    { state: rfc_session.state, pane: rfc_session.pane, sessionId: rfc_session.session_id, lastDialogAt: rfc_session.last_dialog_at&.utc&.iso8601, lastScreen: (rfc_session.last_screen if rfc_session.pane.nil?), turns: turns }
  end
end
