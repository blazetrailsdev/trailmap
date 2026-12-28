# `/packages` — every synced repository's packages (RFC 0222), as cards by name or
# as a table sorted by `?sort=` in `?dir=`, filtered by `?kind=` to Rails
# counterparts or trails-only. The list is each repository's latest `package_meta` commit's, so a
# package no comparison measures is still listed and says "no data".
class PackagesController < ApplicationController
  Row = Struct.new(:name, :rails_counterpart, :api, :tests, :api_note, :tests_note, :combined, :open_stories, :created, keyword_init: true)
  MarkRow = Struct.new(:mark, :latest, :points, keyword_init: true)
  FileRow = Struct.new(:rails_file, :ts_file, :matched, :missing, :test_percent, :stories, keyword_init: true)

  Ratio = Struct.new(:matched, :total, :percent, keyword_init: true)
  Gate = Struct.new(:key, :label, :coverage, :latest, :history, keyword_init: true)

  # The overview's gates, in order; `mark` gates read `package_mark_stats`.
  # calls and call args are not here: api:compare --calls and calls:args write
  # only the synthetic `all` key, so a package page could only say "no data".
  GATES = [
    { key: "api", label: "API surface", model: ApiCompareStat },
    { key: "tests", label: "Tests", model: TestCompareStat },
    { key: "privates", label: "Privates", coverage: "api", model: ApiComparePrivatesStat },
    { key: "assertions", label: "Assertion counts", coverage: "tests", model: TestCompareStat, assertions: true },
    { key: "params", label: "Param names", mark: "params" },
    { key: "predicates", label: "Predicates", mark: "predicates" }
  ].freeze
  # The gates drawn on the percent chart, with their colour slots.
  CHARTED = { "api" => 1, "tests" => 2, "privates" => 3 }.freeze
  # The statuses the overview counts, and the work page's group order.
  COUNTED_STATUSES = %w[ready in-progress blocked done].freeze
  WORK_ORDER = %w[ready in-progress blocked draft].freeze

  # The table's sortable columns: the header, the value it ranks by, and its
  # natural direction.
  SORTS = [
    { key: "name", label: "Package", dir: "asc", value: ->(row) { row.name } },
    { key: "combined", label: "Combined", dir: "desc", value: ->(row) { row.combined&.dig(:percent) } },
    { key: "api", label: "API", dir: "desc", value: ->(row) { row.api&.dig(:percent) } },
    { key: "tests", label: "Tests", dir: "desc", value: ->(row) { row.tests&.dig(:percent) } },
    { key: "ported", label: "Ported", dir: "desc", value: ->(row) { row.api&.dig(:matched) } },
    { key: "remaining", label: "Left", dir: "desc", value: ->(row) { row.api && row.api[:total] - row.api[:matched] } },
    { key: "stories", label: "Open", dir: "desc", value: ->(row) { row.open_stories } },
    { key: "created", label: "Created", dir: "desc", value: ->(row) { row.created } }
  ].freeze
  # The index's package filters, by `kind`.
  KINDS = [
    { key: "all", label: "All" },
    { key: "rails", label: "Rails counterparts" },
    { key: "trails", label: "trails-only" }
  ].freeze

  # The retired catch-all bucket, attributed per story by Story.touching_package.
  CATCH_ALL_BUCKET = "0023-surfaced-deviations"

  def index
    @configured = Stats.configured?
    rows = []
    by_package, @unattributed = Story.open_counts_by_package
    @package_data = package_data?
    if @package_data
      metas = page_metas(PackageMeta.latest.order(:package))
      api = latest_ratios(ApiCompareStat)
      tests = latest_ratios(TestCompareStat)
      measured = first_merged(ApiCompareStat.full_runs).to_a + first_merged(TestCompareStat.full_runs).to_a
      listed = first_merged(PackageMeta)
      rows = metas.map do |meta|
        keys = meta.compare_keys.map { |key| [ meta.repository, key ] }
        api_ratio = ratio_for(api, keys)
        tests_ratio = ratio_for(tests, keys)
        Row.new(name: meta.package, rails_counterpart: meta.rails_counterpart,
                api: api_ratio, tests: tests_ratio,
                api_note: meta.gate_note("api"), tests_note: meta.gate_note("tests"),
                combined: combined_ratio(api_ratio, tests_ratio),
                open_stories: by_package[meta.package],
                created: measured.select { |key, _| keys.include?(key) }.map(&:last).min || listed[[ meta.repository, meta.package ]])
      end
    end
    @total = rows.size
    @view = params[:view] == "table" ? "table" : "grid"
    sort = (@view == "table" && SORTS.find { |s| s[:key] == params[:sort] }) || SORTS.first
    @sort = sort[:key]
    @dir = @view == "table" && %w[asc desc].include?(params[:dir]) ? params[:dir] : sort[:dir]
    @kind = KINDS.find { |k| k[:key] == params[:kind] }&.dig(:key) || "all"
    @kind_counts = { "all" => @total, "rails" => rows.count(&:rails_counterpart), "trails" => rows.count { |row| row.rails_counterpart.nil? } }
    rows = rows.select { |row| row.rails_counterpart.nil? == (@kind == "trails") } unless @kind == "all"
    @rows = sort_packages(rows, @sort, @dir)
  end

  # `/packages/:name` — what the package is, where its gates stand and how
  # they got there (one line per gate over every merged PR), the
  # `parity.config.ts` it is measured under, the files missing most, and the
  # open work.
  def show
    @name = params[:name].to_s
    @meta = latest_meta(@name)
    @sha = @meta.merge_commit_sha
    @blob = blob_url(@meta)
    gates = GATES.map do |gate|
      history =
        if gate[:mark]
          PackageMarkStat.where(repository: @meta.repository, package: @name, mark: gate[:mark]).where.not(total: nil).order(:pr_number).map do |row|
            matched = row.matched || 0
            { pr: row.pr_number, matched: matched, total: row.total, percent: row.total.positive? ? (matched * 1000.0 / row.total).round / 10.0 : 0 }
          end
        else
          gate[:model].full_runs.where(repository: @meta.repository, package: @meta.compare_keys).order(:pr_number).group_by(&:pr_number).map do |pr, rows|
            ratios = rows.map do |row|
              next { matched: row.matched, total: row.total, percent: row.percent } unless gate[:assertions]
              matched = row.matched - (row.assertion_count_mismatch || 0)
              { matched: matched, total: row.matched, percent: row.matched.positive? ? (matched * 1000.0 / row.matched).round / 10.0 : 0 }
            end
            { pr: pr, **sum_ratios(ratios) }
          end
        end
      Gate.new(key: gate[:key], label: gate[:label], coverage: gate[:coverage] || gate[:key], latest: history.last, history: history)
    end
    @measured = gates.select(&:latest).map do |gate|
      percent = gate.latest[:percent]
      { label: gate.label, latest: gate.latest, tone: percent >= 90 ? "good" : percent >= 60 ? "fair" : "poor" }
    end
    @unmeasured = gates.reject(&:latest).map do |gate|
      note = @meta.gate_note(gate.coverage)
      note ? "#{gate.label} (#{note})" : gate.label
    end
    by_key = gates.index_by(&:key)
    title = ->(label, p) { "#{label} · ##{p[:pr]} · #{format("%.1f", p[:percent])}% (#{p[:matched].to_fs(:delimited)} / #{p[:total].to_fs(:delimited)})" }

    @percent_chart = PackageChart.line_chart(
      CHARTED.map do |key, slot|
        gate = by_key[key]
        { label: gate.label, slot: slot, points: gate.history.map { |p| { pr: p[:pr], value: p[:percent], title: title.(gate.label, p) } } }
      end,
      percent: true, format: ->(v) { "#{format("%.1f", v)}%" }
    )
    @surface_charts = %w[api tests].map do |key|
      gate = by_key[key]
      chart = PackageChart.line_chart(
        [
          { label: "total", slot: CHARTED[key], dashed: true, points: gate.history.map { |p| { pr: p[:pr], value: p[:total], title: title.(gate.label, p) } } },
          { label: "matched", slot: CHARTED[key], points: gate.history.map { |p| { pr: p[:pr], value: p[:matched], title: title.(gate.label, p) } } }
        ],
        percent: false, format: ->(v) { v.to_fs(:delimited) }
      )
      { label: gate.label, chart: chart }
    end.select { |panel| panel[:chart].series.any? }

    stories = Story.touching_package(@name)
    statuses = effective_statuses(stories)
    @counts = COUNTED_STATUSES.map { |status| [ status, stories.count { |story| statuses[story.id] == status } ] }
    @rfcs = stories.select { |story| Ranking::OPEN_STORY_STATUSES.include?(statuses[story.id]) }.map(&:rfc_id).uniq.sort
    ids = stories.map(&:id).to_set
    @ready = Story.claimable.select { |story| ids.include?(story.id) }.first(5)
    @hotspots = PackageFileStat.where(merge_commit_sha: @sha, package: @name).where("methods_missing > 0")
                               .order(methods_missing: :desc, rails_file: :asc).limit(5)
  end

  # `/packages/:name/work` — the stories attributed to the package, grouped by
  # RFC, ready first, then in-progress, blocked and draft, done collapsed; and
  # a weekly count of their `done` events.
  def work
    @name = params[:name].to_s
    latest_meta(@name)
    stories = Story.touching_package(@name)
    @statuses = effective_statuses(stories)
    rank = ->(story) { WORK_ORDER.index(@statuses[story.id]) || WORK_ORDER.size }
    @groups = stories.sort_by { |story| [ rank.(story), story.id ] }.group_by(&:rfc_id).sort.to_h
                     .transform_values { |group| group.partition { |story| %w[done closed].exclude?(@statuses[story.id]) } }
    @burndown = Event.where(verb: "done", story_id: stories.map(&:id)).order(:at)
                     .group_by { |event| Time.parse(event.at).utc.to_date.beginning_of_week.iso8601 }
                     .map { |week, events| [ week, events.map(&:story_id).uniq.size ] }
    @max = [ 1, *@burndown.map(&:last) ].max
  end

  # `/packages/:name/deviations` — receipt counts drillable to their sites,
  # marks with their trend, parked tests by cited section, open stories from
  # the package's `backlog` RFC and its surfaced-deviations bucket, and the
  # cited CLAUDE.md sections.
  def deviations
    @name = params[:name].to_s
    meta = latest_meta(@name)
    @sha = meta.merge_commit_sha
    @repository = meta.repository
    @blob = blob_url(meta)
    key = { merge_commit_sha: @sha, package: @name }
    @tags = PackageTagStat.where(key).order(:tag, :receipt).to_a
    sites = PackageTagSite.where(key).order(:file, :line).to_a
    @sites_by_tag = sites.group_by { |site| "#{site.tag} #{site.receipt}" }

    @marks = PackageMarkStat.where(repository: @repository, package: @name).order(:pr_number).group_by(&:mark).sort.map do |mark, rows|
      last = rows.last
      MarkRow.new(mark: mark, latest: mark_latest(last, meta.gate_note(mark)),
                  points: sparkline(rows.map { |r| r.value || r.matched || 0 }))
    end

    @skips = PackageSkipTest.where(key).order(:file, :test_name).group_by { |test| test.cited_anchor.to_s }
    anchors = (sites.map(&:cited_anchor) + @skips.keys).compact_blank.uniq
    @sections = ClaudeMdSection.where(merge_commit_sha: @sha, anchor: anchors).order(:file, :heading).to_a

    buckets = Rfc.where("id LIKE ?", "%-surfaced-deviations").pluck(:id)
                 .select { |id| id.match?(/\A\d{4}-/) && id[5..] == "#{@name}-surfaced-deviations" }
    package_rfcs = Rfc.where(status: "backlog").pluck(:id).select { |id| id.match?(/\A\d{4}-/) && id[5..] == @name }
    @surfaced = Story.where(rfc_id: buckets + package_rfcs, status: Ranking::OPEN_STORY_STATUSES).order(:id).to_a +
      Story.touching_package(@name).select { |story| story.rfc_id == CATCH_ALL_BUCKET && Ranking::OPEN_STORY_STATUSES.include?(story.status) }
  end

  # `/packages/:name/files` — every Rails file of the package: its TS port,
  # methods matched and missing, test match, and the open stories naming the
  # TS path. `?sort=missing` or `?sort=tests` orders files before grouping.
  def files
    @name = params[:name].to_s
    meta = latest_meta(@name)
    @trails_only = meta.rails_counterpart.nil?
    stats = PackageFileStat.where(merge_commit_sha: meta.merge_commit_sha, package: @name).order(:rails_file).to_a
    paths = StoryPath.where(path: stats.filter_map(&:ts_file)).to_a
    open = Story.where(id: paths.map(&:story_id), status: Ranking::OPEN_STORY_STATUSES).pluck(:id).to_set
    stories_by_path = paths.select { |p| open.include?(p.story_id) }.group_by(&:path).transform_values { |ps| ps.map(&:story_id).sort }

    rows = stats.map do |row|
      FileRow.new(rails_file: row.rails_file, ts_file: row.ts_file, matched: row.methods_matched, missing: row.methods_missing,
                  test_percent: row.tests_total.positive? ? (row.tests_matched * 100.0 / row.tests_total).round : nil,
                  stories: stories_by_path.fetch(row.ts_file, []))
    end
    @sort = params[:sort].to_s
    rows = rows.sort_by.with_index { |r, i| [ -r.missing, i ] } if @sort == "missing"
    rows = rows.sort_by.with_index { |r, i| [ r.test_percent || 101, i ] } if @sort == "tests"
    @count = rows.size
    @groups = rows.group_by { |row| File.dirname(row.rails_file) }
  end

  helper_method :index_link

  private
    # `/packages` with `changes` over the current state, defaults left out.
    def index_link(**changes)
      state = { sort: @sort, dir: @dir, kind: @kind, view: @view }.merge(changes)
      natural = (SORTS.find { |s| s[:key] == state[:sort] } || SORTS.first)[:dir]
      query = []
      query << [ "sort", state[:sort] ] unless state[:sort] == "name"
      query << [ "dir", state[:dir] ] unless state[:dir] == natural
      query << [ "kind", state[:kind] ] unless state[:kind] == "all"
      query << [ "view", state[:view] ] unless state[:view] == "grid"
      query.empty? ? packages_path : "#{packages_path}?#{URI.encode_www_form(query)}"
    end

    # `rows` ordered by the sort named `key` in `dir`. A package with no value
    # for it goes last either way, and ties fall back to the name.
    def sort_packages(rows, key, dir)
      value = (SORTS.find { |s| s[:key] == key } || SORTS.first)[:value]
      sign = dir == "asc" ? 1 : -1
      rows.sort do |a, b|
        va = value.(a)
        vb = value.(b)
        if va.nil? || vb.nil?
          next(va.nil? ? 1 : -1) unless va.nil? && vb.nil?
        elsif va != vb
          next (va <=> vb) * sign
        end
        a.name <=> b.name
      end
    end

    # api and tests pooled into one ratio; a single measured side keeps CI's
    # percent.
    def combined_ratio(api, tests)
      sum_ratios([ api, tests ].compact)
    end

    # Each `[repository, key]`'s first merge date in `model`'s table, as
    # `YYYY-MM-DD`.
    def first_merged(model)
      table = model.table_name
      model.joins("JOIN pull_requests p ON p.merge_commit_sha = #{table}.merge_commit_sha")
           .where("p.merged_at IS NOT NULL AND p.merged_at != ''")
           .group("#{table}.repository", "#{table}.package").minimum("p.merged_at")
           .transform_values { |at| at.to_s[0, 10] }
    end

    # Whether STATS_DB holds the package summaries. trailmap's stats-sync job
    # (STATS_SYNC_DB) writes them, so a STATS_DB the trails cron fills has the
    # compare tables and not these.
    def package_data?
      Stats.configured? && PackageMeta.table_exists?
    end

    # Each story's effective status (shared/_status_badge's rule), by id.
    def effective_statuses(stories)
      rfc_status = Rfc.where(id: stories.map(&:rfc_id).uniq).pluck(:id, :status).to_h
      stories.to_h { |s| [ s.id, EffectiveStatus.of(rfc_status[s.rfc_id], s.status) || s.status ] }
    end

    # A mark's latest value: its value, else matched of total (NULL matched as 0), else a dash. `note` replaces a 0 or a dash.
    def mark_latest(row, note)
      return note if note && row.value.to_i.zero? && row.total.nil?
      return row.value.to_s unless row.value.nil?
      return "—" if row.total.nil?
      "#{row.matched || 0} / #{row.total}"
    end

    # Where a synced commit's files are read on GitHub.
    def blob_url(meta)
      "https://github.com/#{meta.repository}/blob/#{meta.merge_commit_sha}"
    end

    # One row per package name: the one `/packages/<name>` is about. Were two
    # repositories to list one name, it is trails' package, else the first
    # repository's by name; the index lists no other, as it would have no page.
    def page_metas(metas)
      metas.group_by(&:package).values.map do |rows|
        rows.each_with_index.min_by { |meta, i| [ meta.repository == Stats::TRAILS_REPOSITORY ? "" : meta.repository, i ] }.first
      end
    end

    # The latest `package_meta` row naming `name`, or a 404. A package its
    # repository has since dropped keeps its page.
    def latest_meta(name)
      find = ->(metas) { page_metas(metas.where(package: name).order(pr_number: :desc)).first }
      meta = find.(PackageMeta.latest) || find.(PackageMeta.all) if package_data?
      meta or raise ActiveRecord::RecordNotFound, "No package #{name}"
    end

    # An SVG polyline's `points` for `values` in an 80×16 box.
    def sparkline(values)
      min = values.min
      span = (values.max - min).nonzero? || 1
      step = values.size > 1 ? 80.0 / (values.size - 1) : 0
      values.each_with_index.map { |v, i| "#{(i * step).round},#{(16 - (v - min) * 16.0 / span).round}" }.join(" ")
    end

    # One ratio for a package whose rows sit under several compare keys
    # (`actionpack`): matched and total summed, the percent recomputed. A
    # single row keeps CI's own percent.
    def sum_ratios(ratios)
      return ratios.first if ratios.size <= 1
      matched = ratios.sum { |r| r[:matched] }
      total = ratios.sum { |r| r[:total] }
      { matched: matched, total: total, percent: total.positive? ? (matched * 1000.0 / total).round / 10.0 : 0 }
    end

    # `ratios` for `keys`, summed over the keys measured on the newest of
    # their commits, so a key the latest run did not write never adds a stale
    # total.
    def ratio_for(ratios, keys)
      found = ratios.values_at(*keys).compact
      pr = found.map { |r| r[:pr] }.max
      sum_ratios(found.select { |r| r[:pr] == pr }.map { |r| r.except(:pr) })
    end

    # Each `[repository, key]`'s result on the latest merge commit that measured
    # it, with that commit's PR.
    def latest_ratios(model)
      table = model.table_name
      model.full_runs
           .where("(repository, package, pr_number) IN (SELECT repository, package, MAX(pr_number) FROM #{table} WHERE scope = 'full' GROUP BY repository, package)")
           .to_h { |row| [ [ row.repository, row.package ], row.slice(:matched, :total, :percent).symbolize_keys.merge(pr: row.pr_number) ] }
    end
end
