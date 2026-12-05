require "test_helper"

# Search pages at its own fixed gear, as the trails app's
# searches-controller test checks: every hit reads its document for a
# snippet, so no page holds more than fifty.
class SearchesControllerTest < ActionDispatch::IntegrationTest
  test "keeps every page at fifty" do
    gear = SearchesController::GEARS.first
    total = 3 * gear + 1
    rfc!("0042-serialize")
    total.times { |n| story!(format("fixed-%03d", n), rfc_id: "0042-serialize", title: "Fixed hit") }

    get "/search", params: { q: "fixed hit", page: "3" }
    assert_response :success
    assert_includes response.body, "#{2 * gear + 1}&ndash;#{3 * gear} of #{total}"
    assert_equal gear, response.body.scan('class="item-row"').size
  end
end
