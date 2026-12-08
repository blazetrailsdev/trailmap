# The geometry of a package page's line charts, drawn as inline SVG by
# packages/_chart. The twin of lib/package-chart.ts, number for number: the
# x axis is the merged trails PR number, and a long history keeps every
# stride-th point counted back from the latest.
module PackageChart
  WIDTH = 720
  HEIGHT = 240
  PAD = { l: 52, r: 156, t: 12, b: 28 }.freeze
  MAX_POINTS = 180

  Series = Struct.new(:label, :slot, :dashed, :path, :end_x, :end_y, :end_text, :dots, keyword_init: true)
  Chart = Struct.new(:series, :y_ticks, :x_ticks, :plot, keyword_init: true)

  module_function

  def f(n) = format("%.1f", n)

  def thin(points)
    return points if points.size <= MAX_POINTS
    stride = (points.size / MAX_POINTS.to_f).ceil
    last = points.size - 1
    points.each_with_index.select { |_, i| (last - i) % stride == 0 }.map(&:first)
  end

  def nice_max(max)
    return 1 if max <= 0
    step = 10**Math.log10(max).floor
    [ 1, 2, 2.5, 5, 10 ].each { |m| return num(m * step) if m * step >= max }
    10 * step
  end

  # 6.25 as "6.25", 50.0 as "50", the way JavaScript prints a number.
  def num(v) = v.is_a?(Float) && v == v.truncate ? v.to_i : v

  # `inputs`: [{ label:, slot:, dashed:, points: [{ pr:, value:, title: }] }].
  def line_chart(inputs, percent:, format:)
    used = inputs.select { |s| s[:points].size >= 2 }.map { |s| s.merge(points: thin(s[:points])) }
    left, right, top, bottom = PAD[:l], WIDTH - PAD[:r], PAD[:t], HEIGHT - PAD[:b]
    plot = { left: left, right: right, top: top, bottom: bottom }
    return Chart.new(series: [], y_ticks: [], x_ticks: [], plot: plot) if used.empty?
    prs = used.flat_map { |s| s[:points].map { |p| p[:pr] } }
    x0 = prs.min
    x1 = prs.max == x0 ? x0 + 1 : prs.max
    y_max = percent ? 100 : nice_max(used.flat_map { |s| s[:points].map { |p| p[:value] } }.max)
    x = ->(pr) { left + (pr - x0).to_f / (x1 - x0) * (right - left) }
    y = ->(v) { bottom - v.to_f / y_max * (bottom - top) }

    placed = []
    series = used.map { |s| [ s, s[:points].last ] }
                 .sort_by { |s, last| [ y.(last[:value]), s[:slot] ] }
                 .map do |s, last|
      ly = y.(last[:value])
      placed.sort.each { |p| ly = p + 14 if (ly - p).abs < 14 }
      placed << ly
      Series.new(label: s[:label], slot: s[:slot], dashed: s[:dashed] || false,
                 path: s[:points].each_with_index.map { |p, i| "#{i.zero? ? "M" : "L"}#{f(x.(p[:pr]))} #{f(y.(p[:value]))}" }.join(" "),
                 end_x: f(right + 6), end_y: f(ly + 4), end_text: "#{s[:label]} #{format.(last[:value])}",
                 dots: s[:points].map { |p| { x: f(x.(p[:pr])), y: f(y.(p[:value])), title: p[:title] } })
    end.sort_by(&:slot)

    y_ticks = (0..4).map do |i|
      v = num(y_max * i / 4.0)
      { y: f(y.(v)), label: percent ? "#{v}%" : ActiveSupport::NumberHelper.number_to_delimited(v) }
    end
    x_ticks = (0..4).map do |i|
      pr = (x0 + (x1 - x0) * i / 4.0).round
      { x: f(x.(pr)), label: "##{pr}" }
    end
    Chart.new(series: series, y_ticks: y_ticks, x_ticks: x_ticks, plot: plot)
  end
end
