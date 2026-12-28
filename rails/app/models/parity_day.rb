# Where one package stood under one comparison run, at the end of one day.
# A PROJECTION of the stats database into the hub; rows are already measured.
class ParityDay < Hub
  BATCH = 500

  # The advisory lock key for a refresh.
  REFRESH_LOCK = 0x7a11_0001

  def self.for_chart(metric_key, packages, since = nil)
    rel = where(metric: metric_key, package: packages).order(:day)
    since ? rel.where("day >= ?", since) : rel
  end

  def self.latest_day
    maximum(:day)&.iso8601
  end

  # The name each `[repository, package]` is charted under. trails' packages, its
  # synthetic `all` totals included, keep their own, and so does a package named
  # after its repository (`sidekiq`). Any other is `<repo>/<package>`, so another
  # repository's `all` is a line of its own and never part of trails'. Where two
  # repositories would share a name, each but trails is `<owner>/<repo>/<package>`.
  def self.series_names(packages)
    short = packages.uniq.to_h do |repository, package|
      repo = repository.split("/").last
      [ [ repository, package ], repository == Stats::TRAILS_REPOSITORY || package == repo ? package : "#{repo}/#{package}" ]
    end
    claims = short.values.tally
    short.to_h do |(repository, package), name|
      shared = repository != Stats::TRAILS_REPOSITORY && claims[name] > 1
      [ [ repository, package ], shared ? "#{repository}/#{package}" : name ]
    end
  end

  # Rebuild the projection, replacing each metric's rows in one transaction.
  def self.refresh_from_stats
    rows = 0
    metrics = 0
    # Every metric's, before any is written: a package has one name on all of them.
    measured = ParityMetric.all.map(&:model).uniq.index_with do |model|
      model.full_runs.distinct.pluck(:repository, :package).select { |_, package| package.present? }
    end
    names = series_names(measured.values.flatten(1))
    ParityMetric.all.each do |metric|
      packages = measured[metric.model].map(&:last).uniq
      next if packages.empty?
      gaps = metric.present_gaps || []
      rolled = metric.model.daily_rollup(packages: packages, columns: metric.columns + gaps).to_a
      next if rolled.empty?

      now = Time.current
      records = rolled.map do |r|
        attrs = r.attributes
        metric.measure(attrs).merge(
          metric: metric.key, repository: attrs["repository"], package: names[[ attrs["repository"], attrs["package"] ]], day: attrs["day"], pr_number: attrs["pr_number"].to_i,
          gaps: gaps.any? ? gaps.to_h { |g| [ g, attrs[g].to_i ] } : nil, created_at: now, updated_at: now
        )
      end
      transaction do
        where(metric: metric.key).delete_all
        records.each_slice(BATCH) { |batch| insert_all!(batch) }
      end
      metrics += 1
      rows += records.size
    end
    { metrics: metrics, rows: rows }
  end

  # Whether the projection is behind, per metric and repository, against the
  # newest day each comparison table actually measured.
  def self.stale?
    return true if none?
    measured = Hash.new { |days, model| days[model] = newest_measured_days(model) }
    ParityMetric.all.any? do |metric|
      projected = where(metric: metric.key).group(:repository).maximum(:day)
      measured[metric.model].any? do |repository, day|
        projected[repository].nil? || day > projected[repository].iso8601
      end
    end
  end

  # `{ repository => "YYYY-MM-DD" }`. A probe per PR, not a join from the
  # comparison rows: there are sixteen of those to a PR. The unary `+` keeps
  # SQLite on the sha's index, not the far slower one that leads with `repository`.
  def self.newest_measured_days(model)
    PullRequest.where("merged_at IS NOT NULL AND merged_at != ''")
               .where("EXISTS (SELECT 1 FROM #{model.table_name} s WHERE s.merge_commit_sha = pull_requests.merge_commit_sha " \
                      "AND +s.repository = pull_requests.repository AND s.scope = 'full')")
               .group(:repository).maximum(Arel.sql("substr(merged_at, 1, 10)"))
  end

  # Refresh if stale and nobody else is. The lock and the refresh share one
  # connection, as Rails' `with_advisory_lock` does.
  def self.refresh_if_stale
    return { ran: false, why: "no-stats-database" } unless Stats.configured?
    return { ran: false, why: "fresh" } unless stale?
    connection_pool.with_connection do |conn|
      return { ran: false, why: "locked" } unless conn.get_advisory_lock(REFRESH_LOCK)
      begin
        { ran: true, rows: refresh_from_stats[:rows] }
      ensure
        unless conn.release_advisory_lock(REFRESH_LOCK)
          Rails.logger.warn("parity refresh: advisory lock #{REFRESH_LOCK} was not held by this connection on release")
        end
      end
    end
  end
end
