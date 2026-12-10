# `/log` — every action taken through the pages, newest first, a tab per kind.
class LogsController < ApplicationController
  Tab = Struct.new(:label, :count, :href, :active, keyword_init: true)

  def index
    @kind = UiAction::KINDS.key?(params[:kind]) ? params[:kind] : "all"
    counts = UiAction::KINDS.keys.index_with { |kind| UiAction.of_kind(kind).count }
    @connected = true
    @tabs = UiAction::KINDS.map do |kind, (label, _)|
      Tab.new(href: log_href(kind), label: label, count: counts[kind], active: kind == @kind)
    end
    @pager = Pager.for(counts[@kind], Pager.requested_page(params[:page])) { |page| log_href(@kind, page) }
    @actions = @pager.total.zero? ? [] : UiAction.newest_first.of_kind(@kind).offset(@pager.from - 1).limit(@pager.to - @pager.from + 1).to_a
  rescue ActiveRecord::ConnectionNotEstablished, ActiveRecord::AdapterNotSpecified
    @connected = false
    @actions = []
  end

  private

  def log_href(kind, page = 1)
    log_path({ kind: (kind unless kind == "all"), page: (page if page > 1) }.compact)
  end
end
