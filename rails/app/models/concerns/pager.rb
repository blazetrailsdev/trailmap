# Where one page sits in a list, for any list served a page at a time.
# `shared/_pager` draws it.
Pager = Struct.new(:page, :pages, :total, :from, :to, :prev_href, :next_href, keyword_init: true) do
  # geared_pagination's ratios, shared by every paged list: the first page,
  # the one nearly every visit reads, is the smallest and fastest; a reader
  # paging on gets more per request. The trails app's `PAGE_GEARS`.
  const_set(:GEARS, [ 50, 100, 250, 500 ].freeze)

  # The page a request means. Digits only; anything else is the first page.
  def self.requested_page(param)
    param.is_a?(String) && param.match?(/\A\d+\z/) ? param.to_i : 1
  end

  # A page past the end is the last page, not an empty one. Offsets and sizes
  # are `PortionAtOffset`'s; the page count is `Recordset#page_count`'s loop
  # over a known total, as these lists are ranked or relayed in memory.
  def self.for(total, requested, gears: Pager::GEARS, &href_for)
    ratios = GearedPagination::Ratios.new(gears)
    pages = 0
    residual = total
    while residual.positive?
      pages += 1
      residual -= ratios[pages]
    end
    pages = [ pages, 1 ].max
    page = requested.clamp(1, pages)
    portion = GearedPagination::PortionAtOffset.new(page_number: page, per_page: ratios)
    first = portion.offset
    new(page: page, pages: pages, total: total,
        from: total.zero? ? 0 : first + 1, to: [ first + portion.limit, total ].min,
        prev_href: page > 1 ? href_for.call(page - 1) : nil,
        next_href: page < pages ? href_for.call(page + 1) : nil)
  end

  # The 1-based page holding the row at 0-based `index`.
  def self.page_holding(index, gears: Pager::GEARS)
    ratios = GearedPagination::Ratios.new(gears)
    page = 1
    finish = ratios[1]
    while index >= finish
      page += 1
      finish += ratios[page]
    end
    page
  end

  # The rows of `list` on this page.
  def slice_of(list)
    list[(from.zero? ? 0 : from - 1)...to] || []
  end
end
