# `/dashboard` — the fleet dashboard, ported from ringo's `/`. The fleet's
# rows are Go-owned process state, streamed through the fleet relay. The one
# thing read from tasks.db is the RFCs waiting for promotion; `?waiting=all`
# lists every one.
class DashboardController < ApplicationController
  # The RFCs waiting for promotion shown before the link to the rest.
  WAITING_SHOWN = 5

  def index
    waiting = Rfc.awaiting_promotion
    @waiting = params[:waiting] == "all" ? waiting : waiting.first(WAITING_SHOWN)
    @waiting_total = waiting.size
    @repos = Repository.spawn_choices
    @missing_checkout = @repos.empty? ? Repository.missing_checkout : nil
    @socket_path = Fleet::SOCKET_PATH
    @control_path = Fleet::CONTROL_PATH
    @reviewers_path = Fleet::REVIEWERS_PATH
    @read_path = Fleet::READ_PATH
    @relay_configured = !Setting.ringo_base.nil?
  end
end
