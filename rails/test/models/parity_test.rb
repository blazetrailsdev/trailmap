require "test_helper"

# The parity projection: ParityMetric's arithmetic, and ParityDay's refresh
# from the stats database into the hub.
class ParityTest < ActiveSupport::TestCase
  def merged(number, sha, at)
    PullRequest.create!(number: number, merge_commit_sha: sha, merged_at: at)
  end

  test "ParityMetric.lookup, its defaults and native?" do
    api = ParityMetric.lookup("api")
    assert_equal [ "matched", "total", true ], [ api.numerator, api.denominator, api.native? ]
    files = ParityMetric.lookup("test_files")
    assert_equal [ "files_mapped", "files_total", false ], [ files.numerator, files.denominator, files.native? ]
    assert_not ParityMetric.lookup("test_assert_count").native?
    assert_nil ParityMetric.lookup("nope")
    assert_nil ParityMetric.new(key: "k", label: "l", model_name: "ApiCompareStat").gaps
  end

  test "ParityMetric#present_gaps keeps the gap columns the table has, nil for none" do
    assert_equal %w[misplaced missing], ParityMetric.lookup("api").present_gaps
    assert_nil ParityMetric.lookup("test_files").present_gaps
  end

  test "ParityMetric#measure: CI's percent for a native metric, a rounded ratio otherwise" do
    assert_equal({ matched: 3, total: 4, percent: 75.5 }, ParityMetric.lookup("api").measure("matched" => 3, "total" => 4, "percent" => 75.5))
    assert_equal({ matched: 2, total: 3, percent: 66.7 },
                 ParityMetric.lookup("test_files").measure("files_mapped" => 2, "files_total" => 3))
    assert_equal({ matched: 8, total: 10, percent: 80.0 },
                 ParityMetric.lookup("test_assert_count").measure("matched" => 10, "assertion_count_mismatch" => 2))
    assert_equal({ matched: 0, total: 0, percent: 0 }, ParityMetric.lookup("test_files").measure({}))
  end

  test "ParityDay.newest_measured_days is the newest merge a table measured, per repository" do
    merged(1, "a", "2026-01-01T09:00:00Z")
    merged(2, "b", "2026-01-03T09:00:00Z")
    ApiCompareStat.create!(merge_commit_sha: "a", pr_number: 1, package: "ar", matched: 1, total: 2, percent: 50)
    ApiCompareStat.create!(merge_commit_sha: "b", pr_number: 2, package: "ar", matched: 1, total: 2, percent: 50, scope: "scoped")
    PullRequest.create!(repository: "o/other", number: 1, merge_commit_sha: "c", merged_at: "2025-01-01T09:00:00Z")
    ApiCompareStat.create!(repository: "o/other", merge_commit_sha: "c", pr_number: 1, package: "ar", matched: 1, total: 2, percent: 50)
    assert_equal({ "blazetrailsdev/trails" => "2026-01-01", "o/other" => "2025-01-01" }, ParityDay.newest_measured_days(ApiCompareStat))
    assert_empty ParityDay.newest_measured_days(ApiCallsStat)

    # A PR with no compare rows measured nothing, whoever else has its merge sha.
    PullRequest.create!(repository: "o/fork", number: 1, merge_commit_sha: "a", merged_at: "2026-02-01T09:00:00Z")
    assert_equal %w[blazetrailsdev/trails o/other], ParityDay.newest_measured_days(ApiCompareStat).keys.sort
  end

  test "ParityDay refreshes from stats, then answers for_chart and latest_day" do
    require_hub!
    merged(1, "a", "2026-01-01T09:00:00Z")
    merged(2, "b", "2026-01-02T09:00:00Z")
    ApiCompareStat.create!(merge_commit_sha: "a", pr_number: 1, package: "ar", matched: 1, total: 2, percent: 50, misplaced: 1, missing: 0)
    ApiCompareStat.create!(merge_commit_sha: "b", pr_number: 2, package: "ar", matched: 3, total: 4, percent: 75, misplaced: 0, missing: 1)
    assert ParityDay.stale?
    assert_equal({ ran: true, rows: 2 }, ParityDay.refresh_if_stale)
    assert_equal({ ran: false, why: "fresh" }, ParityDay.refresh_if_stale)

    rows = ParityDay.for_chart("api", [ "ar" ]).to_a
    assert_equal [ [ "2026-01-01", 1, 50.0, { "misplaced" => 1, "missing" => 0 } ], [ "2026-01-02", 2, 75.0, { "misplaced" => 0, "missing" => 1 } ] ],
                 rows.map { |r| [ r.day.iso8601, r.pr_number, r.percent, r.gaps ] }
    assert_equal [ "2026-01-02" ], ParityDay.for_chart("api", [ "ar" ], "2026-01-02").map { |r| r.day.iso8601 }
    assert_equal "2026-01-02", ParityDay.latest_day
    assert_equal({ metrics: 1, rows: 2 }, ParityDay.refresh_from_stats)
    assert_equal 2, ParityDay.where(metric: "api").count
  end

  test "another repository's rows are series of their own, and leave trails' as they were" do
    require_hub!
    merged(1, "a", "2026-01-02T09:00:00Z")
    ApiCompareStat.create!(merge_commit_sha: "a", pr_number: 1, package: "arel", matched: 1, total: 2, percent: 50)
    ApiCallsStat.create!(merge_commit_sha: "a", pr_number: 1, package: "all", matched: 7, total: 10, percent: 70)
    ParityDay.refresh_if_stale
    trails = -> { ParityDay.where(repository: Stats::TRAILS_REPOSITORY).order(:metric).pluck(:metric, :package, :pr_number, :matched, :total) }
    before = trails.()
    assert_equal [ [ "api", "arel", 1, 1, 2 ], [ "calls", "all", 1, 7, 10 ] ], before

    # An older day than trails' newest: a repository not projected yet is stale all the same.
    side = { repository: "blazetrailsdev/sidekiq", merge_commit_sha: "side1", pr_number: 1 }
    PullRequest.create!(repository: "blazetrailsdev/sidekiq", number: 1, merge_commit_sha: "side1", merged_at: "2026-01-01T09:00:00Z")
    ApiCompareStat.create!(**side, package: "sidekiq", matched: 45, total: 50, percent: 90)
    ApiCompareStat.create!(**side, package: "arel", matched: 1, total: 9, percent: 11.1)
    ApiCallsStat.create!(**side, package: "all", matched: 3, total: 4, percent: 75)
    assert ParityDay.stale?
    ParityDay.refresh_if_stale
    assert_not ParityDay.stale?
    assert_equal before, trails.()
    assert_equal [ [ "sidekiq", 45 ], [ "sidekiq/all", 3 ], [ "sidekiq/arel", 1 ] ],
                 ParityDay.where(repository: "blazetrailsdev/sidekiq").order(:package).pluck(:package, :matched)
    assert_equal [ "blazetrailsdev/sidekiq" ], ParityJson.series(ParityDay.for_chart("api", [ "sidekiq" ]).to_a, "api", [ "sidekiq" ]).pluck(:repository)
  end

  test "ParityDay.series_names keeps trails' names and a package named after its repository, and prefixes any other" do
    sidekiq = "blazetrailsdev/sidekiq"
    names = ParityDay.series_names([ [ Stats::TRAILS_REPOSITORY, "all" ], [ sidekiq, "sidekiq" ], [ sidekiq, "all" ], [ sidekiq, "all" ] ])
    assert_equal %w[all sidekiq sidekiq/all], names.values
  end

  test "ParityDay.series_names gives every repository but trails its full name where two would share one, in any order" do
    packages = [ %w[blazetrailsdev/sidekiq sidekiq], [ Stats::TRAILS_REPOSITORY, "sidekiq" ], %w[a/x all], %w[b/x all] ]
    names = ParityDay.series_names(packages)
    assert_equal %w[blazetrailsdev/sidekiq/sidekiq sidekiq a/x/all b/x/all], names.values
    assert_equal names, ParityDay.series_names(packages.reverse)
  end

  test "a name two repositories share loses neither's rows, and the projection is then fresh" do
    require_hub!
    merged(1, "a", "2026-01-02T09:00:00Z")
    PullRequest.create!(repository: "blazetrailsdev/sidekiq", number: 1, merge_commit_sha: "side1", merged_at: "2026-01-02T10:00:00Z")
    ApiCompareStat.create!(merge_commit_sha: "a", pr_number: 1, package: "sidekiq", matched: 2, total: 9, percent: 22.2)
    ApiCompareStat.create!(repository: "blazetrailsdev/sidekiq", merge_commit_sha: "side1", pr_number: 1, package: "sidekiq", matched: 45, total: 50, percent: 90)
    ParityDay.refresh_if_stale
    assert_equal [ [ "blazetrailsdev/sidekiq", "blazetrailsdev/sidekiq/sidekiq", 45 ], [ Stats::TRAILS_REPOSITORY, "sidekiq", 2 ] ],
                 ParityDay.order(:package).pluck(:repository, :package, :matched)
    assert_not ParityDay.stale?
  end

  test "PackageMeta.latest is each repository's newest commit's packages, however the PR numbers compare" do
    [ [ "o/a", 8, "gone" ], [ "o/a", 9, "one" ], [ "o/a", 9, "two" ], [ "o/b", 1, "old" ], [ "o/b", 2, "three" ] ].each do |repository, pr, package|
      PackageMeta.create!(repository: repository, merge_commit_sha: "#{repository}#{pr}", pr_number: pr, package: package)
    end
    assert_equal [ %w[o/a one], %w[o/b three], %w[o/a two] ], PackageMeta.latest.order(:package).pluck(:repository, :package)
  end
end
