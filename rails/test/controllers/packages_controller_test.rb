require "test_helper"

class PackagesControllerTest < ActionDispatch::IntegrationTest
  setup do
    [ [ "sha1", 1, "removed", nil ], [ "sha2", 2, "arel", "arel" ],
      [ "sha2", 2, "activerecord", "activerecord" ], [ "sha2", 2, "ruby-compat", nil ],
      [ "sha2", 2, "actionpack", "actionpack" ] ].each do |sha, pr, pkg, counterpart|
      PackageMeta.create!(merge_commit_sha: sha, pr_number: pr, package: pkg, rails_counterpart: counterpart)
    end
    ApiCompareStat.create!(merge_commit_sha: "sha1", pr_number: 1, package: "arel", matched: 1, total: 2, percent: 50)
    ApiCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "arel", matched: 9, total: 10, percent: 90)
    TestCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "arel", matched: 3, total: 4, percent: 75)
    PackageMeta.find_by!(package: "actionpack").update!(compare_keys: "actiondispatch,actioncontroller,abstractcontroller")
    ApiCompareStat.create!(merge_commit_sha: "sha1", pr_number: 1, package: "abstractcontroller", matched: 1, total: 100, percent: 1)
    ApiCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "actiondispatch", matched: 3, total: 4, percent: 75)
    ApiCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "actioncontroller", matched: 5, total: 6, percent: 83.3)
    TestCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "actiondispatch", matched: 1, total: 2, percent: 50)
    TestCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "actioncontroller", matched: 1, total: 2, percent: 50)
    TestCompareStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "ruby-compat", matched: 7, total: 8, percent: 87.5)
    # A scoped run's rows, on a full run's commit and on a newer one of its own, change nothing below.
    [ ApiCompareStat, TestCompareStat ].each do |model|
      [ [ "sha2", 2, "arel" ], [ "sha3", 3, "arel" ], [ "sha0", 0, "arel" ], [ "sha3", 3, "activerecord" ] ].each do |sha, pr, pkg|
        model.create!(merge_commit_sha: sha, pr_number: pr, package: pkg, matched: 111, total: 999, percent: 11.1, scope: "scoped")
      end
    end
    PullRequest.create!(number: 3, merge_commit_sha: "sha3", merged_at: "2026-11-03")
    PullRequest.create!(number: 0, merge_commit_sha: "sha0", merged_at: "2020-01-01")
    rfc!("0001-wide", packages: %w[arel activerecord])
    story!("open-arel", rfc_id: "0001-wide", packages: [ "arel" ])
    story!("done-arel", rfc_id: "0001-wide", status: "done", packages: [ "arel" ])
    story!("orphan", rfc_id: "0001-wide")
    PullRequest.create!(number: 1, merge_commit_sha: "sha1", merged_at: "2026-11-01")
    PullRequest.create!(number: 2, merge_commit_sha: "sha2", merged_at: "2026-11-02")
  end

  teardown do
    [ PackageMeta, ApiCompareStat, TestCompareStat, PullRequest ].each(&:delete_all)
  end

  # The package names the page lists, in order (cards or table rows).
  def listed(params = {})
    get "/packages", params: params
    assert_response :success
    response.body.scan(%r{class="pkg-(?:card|name)" href="/packages/([^"]+)"}).flatten
  end

  test "lists the latest package_meta commit by name, and filters by Rails counterpart" do
    assert_equal %w[actionpack activerecord arel ruby-compat], listed
    assert_not_includes response.body, "removed"
    assert_match %r{Rails counterparts <span class="pkg-pill-n">3</span>}, response.body
    assert_equal %w[actionpack activerecord arel], listed(kind: "rails")
    assert_equal %w[ruby-compat], listed(kind: "trails")
    assert_equal 4, listed(kind: "bogus").size
  end

  test "lists the packages of every repository's newest commit, each with its own repository's numbers" do
    repository = "blazetrailsdev/sidekiq"
    PackageMeta.create!(repository: repository, merge_commit_sha: "side1", pr_number: 1, package: "sidekiq", rails_counterpart: "sidekiq")
    PackageMeta.create!(repository: repository, merge_commit_sha: "side0", pr_number: 0, package: "retired")
    PullRequest.create!(repository: repository, number: 1, merge_commit_sha: "side1", merged_at: "2025-01-01")
    ApiCompareStat.create!(repository: repository, merge_commit_sha: "side1", pr_number: 1, package: "sidekiq", matched: 45, total: 50, percent: 90)
    ApiCompareStat.create!(repository: repository, merge_commit_sha: "side1", pr_number: 900, package: "arel", matched: 1, total: 1000, percent: 0.1)
    assert_equal %w[actionpack activerecord arel ruby-compat sidekiq], listed
    assert_includes response.body, "45 / 50"
    assert_includes response.body, "9 / 10"
    assert_not_includes response.body, "1 / 1,000"
    assert_equal 1, response.body.scan("since 2025-01-01").size
  end

  test "lists a name two repositories share once, as the package whose page it links to" do
    [ [ "blazetrailsdev/sidekiq", 900, "arel", 1, 1000 ], [ "o/b", 5, "shared", 4, 88 ], [ "o/a", 1, "shared", 3, 77 ] ].each do |repository, pr, package, matched, total|
      row = { repository: repository, merge_commit_sha: "#{repository}#{pr}", pr_number: pr, package: package }
      PackageMeta.create!(**row)
      ApiCompareStat.create!(**row, matched: matched, total: total, percent: matched * 100.0 / total)
    end
    assert_equal %w[actionpack activerecord arel ruby-compat shared], listed
    assert_includes response.body, "9 / 10"
    assert_not_includes response.body, "1 / 1,000"
    assert_includes response.body, "3 / 77"
    assert_not_includes response.body, "4 / 88"
    get "/packages/shared"
    assert_includes response.body, "a#1</a>"
  end

  test "sorts by each metric, unmeasured packages last in either direction" do
    assert_equal %w[ruby-compat arel actionpack activerecord], listed(view: "table", sort: "combined")
    assert_equal %w[actionpack arel ruby-compat activerecord], listed(view: "table", sort: "combined", dir: "asc")
    assert_equal %w[arel actionpack activerecord ruby-compat], listed(view: "table", sort: "api")
    assert_equal %w[ruby-compat arel actionpack activerecord], listed(view: "table", sort: "tests")
    assert_equal %w[arel actionpack activerecord ruby-compat], listed(view: "table", sort: "ported")
    assert_equal %w[actionpack arel activerecord ruby-compat], listed(view: "table", sort: "remaining")
    assert_equal %w[arel actionpack activerecord ruby-compat], listed(view: "table", sort: "stories")
    assert_equal %w[ruby-compat arel activerecord actionpack], listed(view: "table", sort: "name", dir: "desc")
    assert_equal %w[actionpack arel activerecord ruby-compat], listed(view: "table", sort: "api", dir: "asc")
    assert_equal %w[actionpack arel ruby-compat activerecord], listed(view: "table", sort: "tests", dir: "asc")
    assert_equal %w[actionpack arel activerecord ruby-compat], listed(view: "table", sort: "ported", dir: "asc")
    assert_equal %w[arel actionpack activerecord ruby-compat], listed(view: "table", sort: "remaining", dir: "asc")
    assert_equal %w[actionpack activerecord ruby-compat arel], listed(view: "table", sort: "stories", dir: "asc")
  end

  test "dates a package by the first merged PR that measured it, else its first listing" do
    assert_equal %w[actionpack arel activerecord ruby-compat], listed(view: "table", sort: "created", dir: "asc")
    listed
    assert_includes response.body, "since 2026-11-01"
    assert_includes response.body, "since 2026-11-02"
    assert_equal %w[activerecord ruby-compat actionpack arel], listed(view: "table", sort: "created")
  end

  test "sorts only the table, by its headers; the grid stays by name" do
    assert_equal %w[actionpack activerecord arel ruby-compat], listed(sort: "api")
    assert_not_includes response.body, "pkg-sort"
    assert_includes response.body, 'class="pkg-view" href="/packages?view=table"'
    listed(view: "table", sort: "api")
    assert_includes response.body, '<th class="num on" aria-sort="descending"><a href="/packages?sort=api&amp;dir=asc&amp;view=table">API'
    assert_includes response.body, 'class="pkg-view" href="/packages"'
    assert_equal %w[actionpack arel ruby-compat activerecord], listed(view: "table", sort: "tests", dir: "asc")
    assert_match %r{href="/packages/arel"[\s\S]*?<td class="num">9</td>\s*<td class="num">1</td>\s*<td class="num">1</td>\s*<td class="num muted">2026-11-01</td>}, response.body
    assert_match %r{href="/packages/activerecord"[\s\S]*?<td class="num"><span class="muted">—</span></td>[\s\S]*?<td class="num">—</td>\s*<td class="num">—</td>\s*<td class="num">0</td>\s*<td class="num muted">2026-11-02</td>}, response.body
    assert_includes response.body, '<table class="pkg-index">'
    assert_includes response.body, 'aria-sort="ascending"'
    assert_includes response.body, 'href="/packages?sort=tests&amp;view=table"'
  end

  test "shows each package's latest api and tests ratio, or no data" do
    get "/packages"
    card = ->(name) { start = response.body.index(%(href="/packages/#{name}")); response.body[start...response.body.index("</a>", start)] }
    arel = card.("arel")
    assert_includes arel, '<strong>90%</strong> <span class="muted">9 / 10</span>'
    assert_includes arel, '<strong>75%</strong> <span class="muted">3 / 4</span>'
    assert_includes arel, 'style="width:90%"'
    assert_includes arel, "1 open story"
    ar = card.("activerecord")
    assert_equal 2, ar.scan("no data").size
    assert_not_includes ar, "pkg-fill"
    assert_includes ar, "0 open stories"
  end

  test "sums a package's api and tests ratios across its compare keys" do
    get "/packages"
    start = response.body.index('href="/packages/actionpack"')
    card = response.body[start...response.body.index("</a>", start)]
    assert_includes card, '<strong>80%</strong> <span class="muted">8 / 10</span>'
    assert_includes card, '<strong>50%</strong> <span class="muted">2 / 4</span>'

    get "/packages/actionpack"
    assert_match %r{API surface</div>\s*<div class="pkg-stat-value">80\.0%.*?8 / 10}m, response.body
  end

  test "says a trails-only package has no Rails counterpart, and keeps its test match" do
    get "/packages"
    start = response.body.index('href="/packages/ruby-compat"')
    card = response.body[start...response.body.index("</a>", start)]
    assert_includes card, "trails-only: no Rails counterpart"
    assert_includes card, '<strong>87.5%</strong> <span class="muted">7 / 8</span>'
    assert_not_includes card, "no data"

    get "/packages/ruby-compat"
    assert_includes response.body, '<span class="tag">trails-only</span>'
    assert_match %r{Tests</div>\s*<div class="pkg-stat-value">87\.5%}, response.body
    assert_includes response.body, "trails-only: no Rails files to compare."

    PackageFileStat.create!(merge_commit_sha: "sha2", pr_number: 2, package: "ruby-compat", rails_file: "racc/parser.rb",
                            methods_matched: 3, methods_missing: 2, tests_matched: 0, tests_total: 0)
    get "/packages/ruby-compat"
    assert_includes response.body, '<code>racc/parser.rb</code> <span class="muted">2 missing</span>'
    assert_not_includes response.body, "no Rails files to compare"

    get "/packages/ruby-compat/files"
    assert_includes response.body, "trails-only: no Rails counterpart"
  end

  test "shows the open unattributed story count" do
    get "/packages"
    assert_includes response.body, "1 open story attributed to no package"
  end
end
