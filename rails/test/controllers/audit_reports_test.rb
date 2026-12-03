require "test_helper"
require "minitest/mock"

# `POST /audits`, ported from ../../test/controllers/audit-reports.test.ts.
class AuditReportsTest < ActionDispatch::IntegrationTest
  INGEST = { "HTTP_AUTHORIZATION" => "Bearer audit-test-token" }.freeze
  REPORT = { slug: "api-audit", repo: "blazetrailsdev/trails", body: "# Findings", writtenAt: "2026-11-19T10:20:30Z" }.freeze

  setup do
    @saved_token = ENV["TRAILMAP_INGEST_TOKEN"]
    ENV["TRAILMAP_INGEST_TOKEN"] = "audit-test-token"
  end

  teardown { ENV["TRAILMAP_INGEST_TOKEN"] = @saved_token }

  def report(body, headers = LOOPBACK.merge(INGEST))
    post "/audits", params: body.to_json, headers: headers.merge("CONTENT_TYPE" => "application/json")
    response.status == 401 ? nil : response.parsed_body
  end

  def stored(audit) = [ audit.body.filename.to_s, audit.body.content_type, audit.body.download ]

  test "stores a markdown report and answers its legacy filename" do
    body = report(REPORT.merge(title: "API audit"))

    assert_response :created
    assert_equal({ "id" => "api-audit-20261119T102030Z.md", "url" => "/audits/api-audit-20261119T102030Z.md", "pass" => 1, "passes" => 1 }, body)
    audit = Audit.find(body["id"])
    assert_equal "API audit", audit.title
    assert_equal "blazetrailsdev/trails", audit.repo
    assert_equal [ "api-audit-20261119T102030Z.md", "text/markdown", "# Findings" ], stored(audit)
  end

  test "stores an html report as text/html" do
    body = report(REPORT.merge(format: "html", body: "<p>hi</p>"))

    assert_response :created
    assert_equal "api-audit-20261119T102030Z.html", body["id"]
    assert_equal [ "api-audit-20261119T102030Z.html", "text/html", "<p>hi</p>" ], stored(Audit.find(body["id"]))
  end

  test "stamps a report with no writtenAt with the current second" do
    body = report(slug: "api-audit", repo: "blazetrailsdev/trails", body: "x")

    assert_response :created
    assert_match(/\Aapi-audit-\d{8}T\d{6}Z\.md\z/, body["id"])
  end

  test "answers the existing id for a report it already has" do
    first = report(REPORT)
    again = report(REPORT.merge(body: "# Different"))

    assert_response :ok
    assert_equal first["id"], again["id"]
    assert_equal 1, Audit.count
  end

  test "refuses a second pass with no writtenAt in the same second rather than replaying the first" do
    post = { slug: "api-audit", repo: "blazetrailsdev/trails" }
    travel_to Time.utc(2026, 11, 19, 10, 20, 30.25r) do
      report(post.merge(body: "one"))
      assert_response :created
      second = report(post.merge(body: "two"))

      assert_response :conflict
      assert_nil second["id"]
    end
    assert_equal 1, Audit.count
  end

  test "refuses a post with no writtenAt that loses the race to the unique index" do
    post = { slug: "api-audit", repo: "blazetrailsdev/trails" }
    travel_to Time.utc(2026, 11, 19, 10, 20, 30) do
      report(post.merge(body: "one"))
      lookups = 0
      find_by = Audit.method(:find_by)
      Audit.stub(:find_by, ->(*args, **kw) { (lookups += 1) == 1 ? nil : find_by.call(*args, **kw) }) do
        report(post.merge(body: "two"))
      end

      assert_response :conflict
    end
    assert_equal 1, Audit.count
  end

  test "stores a slug posted again as the next pass of the same audit" do
    report(REPORT)
    second = report(REPORT.merge(body: "# Second pass", writtenAt: "2026-11-19T11:00:00Z"))
    assert_response :created
    third = report(REPORT.merge(format: "html", body: "<p>third</p>", writtenAt: "2026-11-19T12:00:00Z"))
    assert_response :created

    assert_equal({ "id" => "api-audit-20261119T110000Z.md", "url" => "/audits/api-audit-20261119T110000Z.md", "pass" => 2, "passes" => 2 }, second)
    assert_equal({ "id" => "api-audit-20261119T120000Z.html", "url" => "/audits/api-audit-20261119T120000Z.html", "pass" => 3, "passes" => 3 }, third)
    # Nothing is replaced: every pass keeps its own body.
    assert_equal "# Findings", Audit.find("api-audit-20261119T102030Z.md").read
    assert_equal "# Second pass", Audit.find(second["id"]).read
  end

  test "places a pass by when it was written, and keeps another repo's slug apart" do
    report(REPORT)
    other = report(REPORT.merge(repo: "blazetrailsdev/trailmap"))
    earlier = report(REPORT.merge(writtenAt: "2026-11-18T00:00:00Z"))
    again = report(REPORT)

    assert_response :ok
    assert_equal [ 1, 1 ], other.values_at("pass", "passes")
    assert_equal [ 1, 2 ], earlier.values_at("pass", "passes")
    assert_equal [ 2, 2 ], again.values_at("pass", "passes")
  end

  test "admits a 300 KB body" do
    big = "x" * (300 * 1024)
    body = report(REPORT.merge(body: big))

    assert_response :created
    assert_equal big.bytesize, Audit.find(body["id"]).size
  end

  test "refuses a bad slug, an unknown format, an empty body or a writtenAt that is not a time" do
    assert_equal({ "error" => "Slug must be kebab-case" }, report(REPORT.merge(slug: "Bad Slug")))
    assert_response :unprocessable_entity
    assert_equal({ "error" => "Format is not included in the list" }, report(REPORT.merge(format: "pdf")))
    assert_response :unprocessable_entity
    assert_equal({ "error" => "body must be a non-empty string" }, report(REPORT.merge(body: "")))
    assert_response :unprocessable_entity
    assert_equal({ "error" => "repo must be given" }, report(REPORT.merge(repo: "")))
    assert_response :unprocessable_entity
    assert_equal({ "error" => "writtenAt must be a time" }, report(REPORT.merge(writtenAt: "soon")))
    assert_response :unprocessable_entity
    assert_equal 0, Audit.count
  end

  test "requires the ingest token" do
    report(REPORT, LOOPBACK)
    assert_response :unauthorized
    report(REPORT, LOOPBACK.merge("HTTP_AUTHORIZATION" => "Bearer wrong"))
    assert_response :unauthorized
    assert_equal 0, Audit.count
  end

  test "refuses a proxied request" do
    report(REPORT, LOOPBACK.merge(INGEST, "HTTP_X_FORWARDED_FOR" => "203.0.113.9"))

    assert_response :not_found
    assert_equal 0, Audit.count
  end

  test "lists every pass newest first without its body, placed in its audit, and needs no token" do
    report(REPORT)
    report(REPORT.merge(slug: "later-audit", writtenAt: "2026-11-20T00:00:00Z", format: "html", body: "<p>x</p>"))
    report(REPORT.merge(writtenAt: "2026-11-18T00:00:00Z"))

    get "/audit-reports", headers: LOOPBACK

    assert_response :ok
    assert_equal %w[later-audit-20261120T000000Z.html api-audit-20261119T102030Z.md api-audit-20261118T000000Z.md],
                 response.parsed_body.map { |a| a["name"] }
    assert_equal [ [ 1, 1 ], [ 2, 2 ], [ 1, 2 ] ], response.parsed_body.map { |a| a.values_at("pass", "passes") }
    assert_equal({ "name" => "api-audit-20261119T102030Z.md", "repo" => "blazetrailsdev/trails", "slug" => "api-audit",
                   "title" => "api audit", "format" => "md", "when" => "2026-11-19T10:20:30Z", "pass" => 2, "passes" => 2 },
                 response.parsed_body[1])
  end
end
