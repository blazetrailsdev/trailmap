# Every state-changing request a page makes is a UiAction row, which `/log`
# lists. It wraps `process_action` from ApplicationController, outside
# ActionController::Rescue, so a `rescue_from` handler's answer (a 409) is
# what is logged rather than the exception it rescued; an exception nothing
# rescues is logged with the status ExceptionWrapper gives it. Writing the
# row never fails the action.
module ActionLog
  extend ActiveSupport::Concern

  SAFE_METHODS = %w[GET HEAD OPTIONS].freeze

  included do
    # The loopback API turns this off: its callers are the CLI and ringo.
    class_attribute :logs_actions, default: true
  end

  def process_action(*)
    return super if !logs_actions || SAFE_METHODS.include?(request.method)

    raised = nil
    begin
      super
    rescue Exception => e
      raised = e
      raise
    ensure
      record_action(raised)
    end
  end

  private

  def record_action(raised)
    UiAction.record(
      actor: request.get_header("HTTP_REMOTE_USER").to_s.strip.presence,
      verb: request.method,
      path: request.path,
      controller: controller_path,
      action: action_name,
      params: request.filtered_parameters,
      status: raised ? ActionDispatch::ExceptionWrapper.status_code_for_exception(raised.class.name) : response.status
    )
  rescue StandardError => e
    logger.error("ActionLog: could not record #{request.method} #{request.fullpath}: #{e.message}")
  end
end
