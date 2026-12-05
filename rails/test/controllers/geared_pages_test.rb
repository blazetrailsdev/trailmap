require "test_helper"

# The geared lists, as the trails app's tests for them check: the first page
# is the first gear, the next link keeps the tab and sort, and the audits side
# list opens on the page holding the open audit.
class GearedPagesTest < ActionDispatch::IntegrationTest
  FIRST = Pager::GEARS.first

  test "rfcs cut the sorted tab to the first gear and link page 2 with tab and sort" do
    (FIRST + 2).times { |n| Rfc.create!(id: format("9%03d-paged", n), status: "draft", title: "Paged #{n}") }
    rows = ->(body) { body.scan(%r{class="row-title" href="/rfc/([^"]+)"}).flatten }

    get "/rfcs", params: { status: "draft", sort: "id" }
    first = rows.(response.body)
    assert_equal FIRST, first.size
    next_href = response.body[/rel="next" href="([^"]+)"/, 1]
    assert_match(/page=2/, next_href)
    assert_match(/sort=id/, next_href)
    assert_match(/status=draft/, next_href)

    get "/rfcs", params: { status: "draft", sort: "id", page: "2" }
    all = first + rows.(response.body)
    assert_equal all.uniq, all
    assert_operator all.size, :>=, FIRST + 2
  end

  test "audits list the first gear and open on the page holding the open audit" do
    (FIRST + 1).times do |n|
      Audit.create!(slug: "bulk-#{n}", title: "bulk #{n}", format: "md", written_at: Time.utc(2026, 7, 1) + n.hours).tap do |audit|
        audit.body.attach(io: StringIO.new("# bulk #{n}"), filename: "bulk-#{n}.md")
      end
    end

    get "/audits"
    assert_equal FIRST, response.body.scan(/class="audit-item/).size
    assert_includes response.body, 'rel="next" href="/audits?page=2"'

    oldest = Audit.newest_first.last
    get "/audits/#{oldest.to_param}"
    assert_includes response.body, "page 2 of 2"
    assert_includes response.body, 'class="audit-item active"'
    assert_includes response.body, %(rel="prev" href="/audits/#{oldest.to_param}?page=1")

    # /audits?page=2 opens that page's first audit, a row of the list beside it.
    get "/audits", params: { page: "2" }
    first_of_page2 = Audit.by_passes(Audit.newest_first)[FIRST].first
    assert_includes response.body, "page 2 of 2"
    assert_includes response.body, %(class="audit-item active" href="/audits/#{first_of_page2.to_param}")

    # An explicit page= beats the page holding the open audit.
    get "/audits/#{oldest.to_param}", params: { page: "1" }
    assert_includes response.body, "page 1 of 2"
    assert_not_includes response.body, 'class="audit-item active"'
    assert_includes response.body, %(rel="next" href="/audits/#{oldest.to_param}?page=2")
  end
end
