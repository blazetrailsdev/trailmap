require "test_helper"
require "minitest/mock"

class ApplicationHelperTest < ActionView::TestCase
  test "sign_in_enabled? follows the OIDC settings" do
    assert_not sign_in_enabled?
    Oidc.stub(:configured?, true) { assert sign_in_enabled? }
  end

  test "nav_mark marks the exact page and the section a page is in" do
    assert_equal "page", nav_mark("/rfcs", "/rfcs")
    assert_equal "section", nav_mark("/rfcs", "/rfc/0234-no-void-promises")
    assert_equal "section", nav_mark("/backlog", "/story/a-story")
    assert_equal "section", nav_mark("/packages", "/packages/activerecord/files")
    assert_equal "section", nav_mark("/sessions", "/panes/42")
    assert_nil nav_mark("/packages", "/packagesx")
    assert_nil nav_mark("/rfcs", "/backlog")
  end

  test "nav_mark reads the request, marking only a GET or HEAD" do
    request.path = "/rfcs"
    assert_equal "page", nav_mark("/rfcs")
    request.request_method = "POST"
    assert_nil nav_mark("/rfcs")
  end

  test "nav_mark unescapes both sides" do
    assert_equal "page", nav_mark("/rfcs", "/rfc%73")
    assert_equal "section", nav_mark("/packages", "/packages/a%20b")
    assert_equal "page", nav_mark("/rfcs/", "/rfcs")
    assert_equal "section", nav_mark("/sessions/", "/panes/42")
  end

  test "document_title joins the parts, drops the blank ones and ends with the site" do
    document_title "Backlog", nil, false, " ", "page 2 of 3"
    assert_equal "Backlog · page 2 of 3 · trailmap", content_for(:title)
  end

  test "page_of names a page past the first" do
    assert_equal "", page_of(Pager.for(10, 1) { "" })
    assert_equal "page 2 of 2", page_of(Pager.for(60, 2) { "" })
  end

  test "rfc_number is the number that leads the id, else the id" do
    assert_equal "RFC 0136", rfc_number("0136-trailmap")
    assert_equal "RFC draft", rfc_number("draft")
  end
end
