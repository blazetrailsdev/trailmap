# `/log` — every action taken through the pages, newest first.
class LogsController < ApplicationController
  def index
    total = UiAction.count
    @connected = true
    @pager = Pager.for(total, Pager.requested_page(params[:page])) { |page| log_path(page: page) }
    @actions = total.zero? ? [] : UiAction.newest_first.offset(@pager.from - 1).limit(@pager.to - @pager.from + 1).to_a
  rescue ActiveRecord::ConnectionNotEstablished, ActiveRecord::AdapterNotSpecified
    @connected = false
    @actions = []
  end
end
