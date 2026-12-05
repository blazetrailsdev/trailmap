# `/search?q=` — stories and RFCs by id, title and body (Search has the
# matching and ranking), paged by the shared pager at its own fixed gear.
class SearchesController < ApplicationController
  # Search's own gears: a fixed fifty. Every hit on a page reads its document
  # for the snippet (Search.with_snippets), so the list gears' 250 or 500
  # would be that many file reads in one request. The trails app's SEARCH_GEARS.
  GEARS = [ 50 ].freeze

  def show
    raw = params[:q]
    @asked = raw.is_a?(String) ? raw.strip : ""
    @phrase = Search.phrase(raw)
    hits = @phrase.nil? ? [] : Search.search(@phrase)
    @pager = Pager.for(hits.size, Pager.requested_page(params[:page]), gears: GEARS) do |page|
      # Not `search_path(q:, page:)`: that sorts `page` first and writes a space `+`.
      "#{search_path}?q=#{ERB::Util.url_encode(@phrase.to_s)}&page=#{page}"
    end
    @hits = Search.with_snippets(@pager.slice_of(hits), @phrase.to_s)
    @too_short = !@asked.empty? && @phrase.nil?
    @min_length = Search::MIN_LENGTH
    @max_length = Search::MAX_LENGTH
  end
end
