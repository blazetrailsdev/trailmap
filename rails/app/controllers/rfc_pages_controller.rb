# `/rfcs` and `/rfc/<id>` — the RFC list and show page, ports of ringo's
# `/rfcs` script and `HandleRFCPage`. Tabs are links, not a client filter.
class RfcPagesController < ApplicationController
  # ringo's STATUS_ORDER; active is the default view.
  STATUS_TABS = %w[active backlog draft postponed closed superseded].freeze
  # Each tab's label, capitalised as `/backlog`'s are; one backlog per package.
  TAB_LABELS = { "active" => "Active", "backlog" => "Packages", "draft" => "Draft", "postponed" => "Postponed",
                 "closed" => "Closed", "superseded" => "Superseded" }.freeze

  Tab = Struct.new(:key, :label, :count, :href, :active, keyword_init: true)
  SortOption = Struct.new(:key, :label, :title, :href, :active, keyword_init: true)
  Tick = Struct.new(:kind, :pct, :title, keyword_init: true)
  Row = Struct.new(:id, :title, :owner, :priority, :superseded_by, :clusters, :counts, :bar, :bar_length,
                   :stalled, :ticks, :story_total, :open_days, keyword_init: true)
  StoryRow = Struct.new(:id, :title, :status, :est_loc, :cluster, :priority, keyword_init: true)
  RefineRow = Struct.new(:at, :outcome, :html, keyword_init: true)

  def index
    # The default sort stays off the URL, as rfc-sort.js keeps it off with
    # JavaScript: a no-JS submit of the sort menu lands on the bare address.
    return redirect_to rfcs_path(status: (params[:status] if params[:status].is_a?(String)).presence) if params[:sort] == "priority"

    rfcs = Rfc.all.to_a
    by_rfc = Hash.new { |h, k| h[k] = [] }
    held_by_rfc = Hash.new { |h, k| h[k] = [] }
    story_rfc = {}
    held = Story.dep_held_ids
    Story.pluck(:rfc_id, :status, :id).each do |rfc_id, status, id|
      story_rfc[id] = rfc_id
      by_rfc[rfc_id] << status
      held_by_rfc[rfc_id] << held.include?(id)
    end
    events = Event.where(verb: %w[new spawn]).order(:at, :id).pluck(:at, :verb, :story_id, :rfc_id, :detail).map do |at, verb, story_id, rfc_id, detail|
      RfcMarks::MarkEvent.new(at: at.to_s, verb: verb, story_id: story_id, rfc_id: rfc_id, detail: detail)
    end

    tab_counts = rfcs.map(&:status).tally
    story_counts = rfcs.to_h { |r| [ r.id, RfcProgress.story_counts(by_rfc.fetch(r.id, [])) ] }
    # Over every RFC, not the tab's: the scale must not move with the tab.
    bar_scale = RfcProgress.bar_scale(rfcs.map { |r| by_rfc.fetch(r.id, []).size })
    reports = RfcRefinement.pluck(:rfc_id, :created_at, :stories).map do |rfc_id, at, stories|
      RfcMarks::RefineReport.new(rfc_id: rfc_id, at: at.utc.iso8601, stories: stories)
    end
    marks = RfcMarks.collect(rfcs.to_set(&:id), story_rfc, events, reports)

    @filter = STATUS_TABS.include?(params[:status]) ? params[:status] : "active"
    @sort = RfcProgress::INDEX_SORTS.any? { |o| o.key == params[:sort] } ? params[:sort] : "priority"
    # The default is left off a URL, so `/rfcs` stays the canonical address.
    sort_param = @sort == "priority" ? {} : { sort: @sort }
    @total = rfcs.size
    @tabs = STATUS_TABS.map do |s|
      Tab.new(key: s, label: TAB_LABELS.fetch(s, s), count: tab_counts.fetch(s, 0), href: rfcs_path(status: s, **sort_param), active: s == @filter)
    end
    @sorts = RfcProgress::INDEX_SORTS.map do |o|
      SortOption.new(key: o.key, label: o.label, title: o.title, active: o.key == @sort,
                     href: rfcs_path(status: @filter, **(o.key == "priority" ? {} : { sort: o.key })))
    end
    shown = RfcProgress.sort_rfcs_for_index(rfcs.select { |r| r.status == @filter }, @sort, story_counts)
    # Sorted whole, then cut: only the page's rows are built.
    @pager = Pager.for(shown.size, Pager.requested_page(params[:page])) do |page|
      rfcs_path(status: @filter, **(@sort == "priority" ? {} : { sort: @sort }), page: page)
    end
    @rows = @pager.slice_of(shown).map do |rfc|
      own = by_rfc.fetch(rfc.id, [])
      bar_length = RfcProgress.bar_length(own.size, bar_scale)
      ticks = marks.fetch(rfc.id, []).select { |m| m.count.positive? }.map do |m|
        Tick.new(kind: m.kind, pct: RfcProgress.bar_length(m.count, bar_scale).pct, title: RfcMarks.title(m))
      end
      Row.new(id: rfc.id, title: rfc.title || rfc.id, owner: rfc.owner, priority: rfc.priority,
              superseded_by: rfc.superseded_by, clusters: rfc.clusters, counts: RfcProgress.story_counts(own),
              bar: RfcProgress.status_counts(own, rfc.status, held_by_rfc.fetch(rfc.id, [])), bar_length: bar_length,
              stalled: RfcProgress.stalled?(rfc.status, own),
              # A tick at the bar's own end says nothing and smears the tip.
              ticks: ticks.select { |t| (t.pct - bar_length.pct).abs >= 0.5 },
              story_total: own.size,
              open_days: RfcProgress.terminal?(rfc.status) ? nil : Elapsed.days_since(rfc.created_on))
    end
  end

  # A missing RFC renders the page with a 404, naming the id.
  def show
    render_show(params[:id].to_s, nil, :ok)
  end

  # `/rfc/<id>/stories` — the Stories tab: progress and the story list.
  def story_list
    @tab = "stories"
    render_show(params[:id].to_s, nil, :ok)
  end

  # `/rfc/<id>/refinements` — ringo's Refinements tab: the newest refine
  # report, then the earlier ones, newest first. An unknown id is a 404.
  def refinements
    @tab = "refinements"
    render_show(params[:id].to_s, nil, :ok)
  end

  # `/rfc/<id>/session` — the Session tab's shell; `rfc-session.js` fills it
  # from `RfcSessionsController`.
  def discussion
    @tab = "session"
    render_show(params[:id].to_s, nil, :ok)
  end

  # `POST /rfc/<id>/status` — ringo's `HandleRFCStatus`: only a move
  # `RfcStatus.moves` offers, then the CLI's rules (`RfcStatus.set`).
  def move
    id = params[:id].to_s
    rfc = Rfc.find_by(id: id)
    return render_show(id, nil, :not_found) if rfc.nil?
    to = params[:status].to_s
    unless RfcStatus.moves(rfc.status).any? { |m| m.to == to }
      return render_show(id, %(rfc #{id} is "#{rfc.status}"; cannot move it to "#{to}"), :conflict)
    end
    mutate(id) { RfcStatus.set(id, to, reason: params[:reason]) }
  end

  # `POST /rfc/<id>/priority` — ringo's RFC-page priority control, the CLI's
  # `rfc-priority <rfc> <n|clear>`. A blank field or `clear` clears it.
  def priority
    id = params[:id].to_s
    rfc = Rfc.find_by(id: id)
    return render_show(id, nil, :not_found) if rfc.nil?
    raw = params[:priority].to_s.strip
    value = if raw.empty? || raw == "clear" then nil
    elsif raw.match?(/\A\d+\z/) then raw.to_i
    else raw
    end
    mutate(id) { rfc.priority_set(value) }
  end

  # `POST /rfc/<id>/ready-drafts` — ringo's `HandleRFCReadyDrafts`.
  def ready_drafts
    id = params[:id].to_s
    mutate(id) { RfcStatus.ready_drafts(id) }
  end

  private

  def mutate(id)
    yield
    redirect_to tab_path(id), status: :see_other
  rescue VerbExit => e
    render_show(id, e.message, e.code == 1 ? :unprocessable_entity : :conflict)
  end

  # The tab a form was posted from (its `tab` field): a move lands back on it.
  def posted_tab
    params[:tab].to_s.presence_in(%w[stories refinements session]) || "readme"
  end

  def tab_path(id)
    { "readme" => :rfc_path, "stories" => :rfc_stories_path, "refinements" => :rfc_refinements_path, "session" => :rfc_session_path }
      .fetch(posted_tab).then { |helper| public_send(helper, id) }
  end

  # Each finished story's newest finishing event, in epoch ms.
  def finished_at(stories)
    ids = stories.select { |s| %w[done closed].include?(s.status) }.map(&:id)
    return {} if ids.empty?
    Event.where(story_id: ids, verb: RfcProgress::FINISHING_VERBS).pluck(:story_id, :at).each_with_object({}) do |(id, at), out|
      ms = (Time.iso8601(at.to_s).to_f * 1000 rescue nil)
      out[id] = ms if ms && ms > (out[id] || -Float::INFINITY)
    end
  end

  def render_show(id, refusal, status)
    # A refusal renders in place, with its message. The Stories tab renders from the show data alone; Refinements
    # and Session need their own loads, so a refusal from them shows on the README, as before this change.
    @tab ||= posted_tab == "stories" ? "stories" : "readme"
    @refines = []
    @refine_count = nil
    @id = id
    @refusal = refusal
    @moves = []
    @has_drafts = false
    @can_batch = false
    @can_sunset = false
    @hidden_finished = 0
    @rfc = @id.empty? ? nil : Rfc.find_by(id: @id)
    @body = nil
    @more_body = nil
    @error = ""
    return render :show, status: :not_found if @rfc.nil?

    own = Story.where(rfc_id: @id).to_a
    held = Story.dep_held_ids(own.map(&:id))
    stories = RfcProgress.order_stories_for_rfc(own, @rfc.status, held)
    stories, @hidden_finished = @rfc.status == "backlog" ? RfcProgress.trim_backlog_stories(stories, finished_at(own)) : [ stories, 0 ]
    @stories = stories.map do |s|
      StoryRow.new(id: s.id, title: s.title || s.id, status: EffectiveStatus.shown(@rfc.status, s.status, held.include?(s.id)).to_s,
                   est_loc: s.est_loc, cluster: s.cluster, priority: s.priority)
    end
    @counts = RfcProgress.story_counts(own.map(&:status))
    doc = Document.read(@rfc.file_path)
    lead, rest = Document.split_first_section(doc.markdown)
    @body = lead.empty? ? nil : helpers.render_markdown(lead)
    @more_body = rest.empty? ? nil : helpers.render_markdown(rest)
    @error = doc.error
    @moves = RfcStatus.moves(@rfc.status)
    # A backlog's drafts stay drafts: readying them would queue nothing, since a
    # backlog RFC never feeds the ready queue.
    @has_drafts = @rfc.status != "backlog" && own.any? { |s| s.status == "draft" }
    # What ringo's batch could lead with (`rfcBatch` via `dispatchableStories`,
    # webhook/spawnloop.go): an unassigned story that is not dep-held and is
    # ready, or a draft under a draft or backlog RFC (`batchTakesDrafts`).
    takes_drafts = %w[draft backlog].include?(@rfc.status)
    @can_batch = own.any? do |s|
      !held.include?(s.id) && s.assignee.blank? &&
        (s.status == "ready" || (takes_drafts && s.status == "draft"))
    end
    # A sunset winds down an active RFC; the others are iceboxed or ended.
    @can_sunset = @rfc.status == "active"
    if @tab == "refinements"
      @refines = RfcRefinement.with_attached_summary.merge(RfcRefinement.for_rfc(@id)).map do |r|
        html = begin
          summary = r.summary.attached? ? r.summary.download.force_encoding(Encoding::UTF_8) : ""
          summary.empty? ? nil : helpers.render_markdown(summary)
        rescue ActiveStorage::FileNotFoundError
          helpers.unreadable_report(r.summary.filename.to_s)
        end
        RefineRow.new(at: r.created_at, outcome: r.outcome, html: html)
      end
      @refine_count = @refines.size
    else
      @refine_count = RfcRefinement.where(rfc_id: @id).count
    end
    render :show, status: status
  end
end
