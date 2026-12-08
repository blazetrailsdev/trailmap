require "test_helper"

# The twin of test/lib/package-chart.test.ts: the same inputs, the same numbers.
class PackageChartTest < ActiveSupport::TestCase
  def pts(values) = values.map { |pr, value| { pr: pr, value: value, title: "##{pr}" } }

  test "rounds a ceiling up to 1, 2, 2.5 or 5 times a power of ten" do
    assert_equal [ 1, 10, 5000, 2500, 100 ], [ 0, 7, 3684, 2001, 100 ].map { |v| PackageChart.nice_max(v) }
  end

  test "thins a long history to every stride-th point, keeping the latest" do
    kept = PackageChart.thin((0...400).to_a)
    assert_equal 399, kept.last
    assert_operator kept.size, :<=, 180
  end

  test "lays percent lines on a 0–100 scale across the PR range" do
    chart = PackageChart.line_chart([ { label: "API", slot: 1, points: pts([ [ 10, 0 ], [ 20, 100 ] ]) } ], percent: true, format: ->(v) { "#{v}%" })
    assert_equal "M52.0 212.0 L564.0 12.0", chart.series[0].path
    assert_equal "API 100%", chart.series[0].end_text
    assert_equal %w[0% 25% 50% 75% 100%], chart.y_ticks.map { |t| t[:label] }
    assert_equal %w[#10 #13 #15 #18 #20], chart.x_ticks.map { |t| t[:label] }
  end

  test "draws nothing for a series with one point" do
    assert_empty PackageChart.line_chart([ { label: "API", slot: 1, points: pts([ [ 1, 5 ] ]) } ], percent: true, format: :to_s.to_proc).series
  end

  test "nudges colliding end labels apart" do
    chart = PackageChart.line_chart([ { label: "a", slot: 1, points: pts([ [ 1, 0 ], [ 2, 100 ] ]) }, { label: "b", slot: 2, points: pts([ [ 1, 0 ], [ 2, 99 ] ]) } ],
                                    percent: true, format: :to_s.to_proc)
    assert_in_delta 14, chart.series[1].end_y.to_f - chart.series[0].end_y.to_f, 0.5
  end
end
