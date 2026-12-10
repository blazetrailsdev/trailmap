# `around_action :log_action`: every state-changing request a page makes is a
# UiAction row, which `/log` lists. Around, so an action that raises is logged
# with the 500 it becomes. Writing the row never fails the action.
module ActionLog
  extend ActiveSupport::Concern

  SAFE_METHODS = %w[GET HEAD OPTIONS].freeze

  included do
    around_action :log_action
  end

  private

  def log_action
    return yield if SAFE_METHODS.include?(request.method)

    failed = false
    begin
      yield
    rescue Exception
      failed = true
      raise
    ensure
      begin
        UiAction.record(
          actor: request.headers["Remote-User"].to_s.strip.presence,
          verb: request.method,
          path: request.path,
          controller: controller_path,
          action: action_name,
          params: request.filtered_parameters,
          status: failed ? 500 : response.status
        )
      rescue StandardError => e
        logger.error("ActionLog: could not record #{request.method} #{request.fullpath}: #{e.message}")
      end
    end
  end
end
