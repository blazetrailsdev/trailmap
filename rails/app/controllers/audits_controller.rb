# `/audits`, `/audits/<file>` and `/audits/<file>/raw` — the agent-written
# progress reports, ported from ringo's webhook/audits.go. The route checks
# the filename; a well-formed one with no audit is RecordNotFound, a 404.
#
# An audit is often several passes, each its own report under the same
# (repo, slug). The list has one row per audit, which opens its latest pass;
# the open audit lists its passes, and an earlier one keeps its own url.
class AuditsController < ApplicationController
  # HTML whatever the id's extension says: Rails 8.1 registers :md, and with
  # `format: false` a request takes its format from the path's extension, so
  # `/audits/a.md` would look for an `md` template. `raw` ends in `/raw`.
  before_action -> { request.format = :html }, only: %i[index show]

  # `?page=3` opens that page's first audit, so the open audit is always a
  # row of the list beside it.
  def index
    @groups = Audit.by_passes(Audit.newest_first)
    from = Pager.for(@groups.size, Pager.requested_page(params[:page])) { "" }.from
    load_selected(@groups[[ from - 1, 0 ].max]&.first)
  end

  def show
    selected = Audit.find(params[:id])
    @groups = Audit.by_passes(Audit.newest_first)
    load_selected(selected) { |page| audit_path(selected, page: page) }
    render :index
  end

  # One audit on its own. Agent-written and served from this origin, so it is
  # sandboxed to an opaque origin; scripts run, since an `.html` report's
  # charts are scripts. A POST from it carries `Origin: null`, which forgery
  # protection refuses on a page and LoopbackOnly refuses on the API.
  def raw
    audit = Audit.find(params[:id])
    begin
      source = audit.read
    rescue ActiveStorage::FileNotFoundError
      return render plain: helpers.unreadable_message(audit.to_param), status: :not_found
    end
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    response.headers["Content-Security-Policy"] = "sandbox allow-scripts"
    return render html: source.html_safe, layout: false if audit.html?
    @title = audit.title
    @body = helpers.render_markdown(Document.strip_frontmatter(source))
    render layout: false
  end

  private

  # Markdown renders inline; an `.html` audit only ever in the sandboxed frame.
  def load_selected(selected, &href_for)
    @selected = selected
    @passes = @groups.find { |group| group.include?(selected) } || []
    # The side list is paged; with no `page=` it opens on the page holding
    # the open audit, so following a link in it never moves the list.
    @total = @groups.size
    requested = params[:page].nil? ? Pager.page_holding(@groups.index(@passes) || 0) : Pager.requested_page(params[:page])
    @pager = Pager.for(@total, requested, &(href_for || ->(page) { audits_path(page: page) }))
    @groups = @pager.slice_of(@groups)
    @body = selected.nil? || selected.html? ? nil : helpers.render_markdown(Document.strip_frontmatter(selected.read))
  rescue ActiveStorage::FileNotFoundError
    @body = helpers.unreadable_report(selected.to_param)
  end
end
