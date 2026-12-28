require "test_helper"

# The dashboard's RFCs waiting for promotion, ported from
# ../../test/controllers/dashboard-controller.test.ts.
class DashboardWaitingTest < ActionDispatch::IntegrationTest
  def entries(params = {})
    get "/dashboard", params: params
    assert_response :ok
    css_select("#waitingRfcs .row-main").map { |row| row.text.squish }
  end

  test "lists both gates, oldest first, and says which one is closed" do
    rfc!("0300-both", status: "draft", title: "Both", created_on: 30.days.ago.utc.iso8601)
    story!("both-one", rfc_id: "0300-both", status: "draft")
    story!("both-ready", rfc_id: "0300-both", status: "ready")
    rfc!("0301-started", title: "Started", created_on: 20.days.ago.utc.iso8601)
    story!("started-ready", rfc_id: "0301-started", status: "ready")
    story!("started-one", rfc_id: "0301-started", status: "draft")
    story!("started-two", rfc_id: "0301-started", status: "draft")
    rfc!("0302-empty", status: "draft", title: "Empty")

    assert_equal [
      "Both RFC is draft stories are draft 0300-both · 1 draft story · 1 ready, held by the RFC · open 30d",
      "Started stories are draft 0301-started · 2 draft stories · open 20d",
      "Empty RFC is draft 0302-empty · 0 draft stories"
    ], entries
  end

  test "leaves out every other status, and is absent when nothing waits" do
    %w[backlog postponed closed superseded].each do |status|
      rfc!("0400-#{status}", status: status, title: status)
      story!("#{status}-draft", rfc_id: "0400-#{status}", status: "draft")
    end

    assert_empty entries
    assert_no_match(/Waiting for promotion/, response.body)
  end

  test "caps the list at five and links to the rest" do
    (1..6).each { |i| rfc!("050#{i}-idea", status: "draft", title: "Idea #{i}", created_on: i.days.ago.utc.iso8601) }

    assert_equal 5, entries.size
    assert_includes response.body, '<a href="/dashboard?waiting=all#waitingRfcs">Show all 6</a>'
    assert_equal 6, entries(waiting: "all").size
    assert_no_match(/Show all/, response.body)
  end
end
