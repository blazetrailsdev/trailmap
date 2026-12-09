# Which stories the backlog list shows under each tab, and in what order.
# Ported from ringo's backlog page (webhook/backlog.go); the ready-queue ORDER
# is `Story.claimable`, not re-derived here.
module Backlog
  # RFC states that put every story under them on ice (ICEBOX_RFC_STATUS).
  ICEBOX_RFC_STATUSES = %w[draft postponed].freeze

  FILTERS = %w[open done ready draft blocked icebox backlogs].freeze

  # ringo's STATUS_ORDER: actionable first, done last.
  STATUS_ORDER = %w[in-progress claimed ready blocked draft done].freeze

  # What the list needs of a story; `status` is the EFFECTIVE one.
  Row = Struct.new(:id, :rfc_id, :status, keyword_init: true)

  module_function

  def filter?(value)
    FILTERS.include?(value)
  end

  # Iced is judged by the PARENT RFC's status, never the story's own.
  def iceboxed?(story, rfc_status)
    ICEBOX_RFC_STATUSES.include?(rfc_status[story.rfc_id].to_s)
  end

  # One tab's predicate, ringo's `matchesFilter`.
  def matches?(story, filter, rfc_status)
    # trailmap's own tab: unfinished stories of the per-package backlog RFCs.
    return rfc_status[story.rfc_id] == "backlog" && !%w[done closed].include?(story.status) if filter == "backlogs"

    iced = iceboxed?(story, rfc_status)
    case filter
    when "icebox" then iced && story.status != "done"
    when "open" then story.status != "done" && !iced
    when "done" then story.status == "done"
    when "draft" then story.status == "draft" && !iced
    else story.status == filter
    end
  end

  # Status group first, then the ready queue in pick order, then id.
  def order(stories, queue_pos)
    # Status, then queue position, then the unqueued by id.
    rank = lambda do |s|
      at = queue_pos[s.id]
      [ STATUS_ORDER.index(s.status) || 99, at ? 0 : 1, at || 0 ]
    end
    LocaleCompare.sort(stories, rank: rank, &:id)
  end
end
