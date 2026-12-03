# `POST /audits` — an audit agent's report, replacing the file
# `audit-report/run.sh` wrote: slug, repo and body, with an optional format
# (md default, or html), title and writtenAt (now, to the second, when absent).
# The body is attached as `<slug>-<stamp>.<format>`; 201 {id, url, pass,
# passes}, id the filename `to_param` gives. A slug names an audit, not one
# report: posting it again for the same repo adds the next pass and replaces
# nothing. `pass` counts from 1 at the oldest; `passes` is how many the audit
# now has. A post that names its writtenAt and finds that (repo, slug,
# writtenAt) stored answers 200 with its id, for the import, as does one that
# loses the race to the unique index. A post with no writtenAt never replays:
# its second already holding a pass of the slug is a 409, found first or
# through the race. A bad slug, unknown format, empty body or a writtenAt that
# is not a time is a 422, as is a missing repo. Needs the ingest bearer token.
class AuditReportsController < ApiController
  include IngestToken
  skip_before_action :require_ingest_token, only: :index

  # `GET /audit-reports` — every audit, newest first, without its body, for
  # ringo's Audits list. Not `GET /audits`: that is the page. Every pass is a
  # row; `pass` of `passes` places it in its audit. Needs no token.
  def index
    audits = Audit.newest_first.to_a
    place = Audit.by_passes(audits).flat_map { |group| group.each_with_index.map { |a, i| [ a.id, [ group.size - i, group.size ] ] } }.to_h
    render json: audits.map { |a|
      { name: a.to_param, repo: a.repo, slug: a.slug, title: a.title, format: a.format, when: a.written_at.utc.iso8601,
        pass: place[a.id].first, passes: place[a.id].last }
    }
  end

  # The 409 for a post with no writtenAt whose second already holds a pass of its slug.
  SAME_SECOND = { error: "a pass of this slug was already stored this second; post again, or give writtenAt" }.freeze

  def create
    body = params[:body]
    body = "" if body.nil?
    return render json: { error: "body must be a non-empty string" }, status: :unprocessable_entity unless body.is_a?(String) && body != ""

    written_at_ = param(:writtenAt)
    begin
      written_at = written_at_ ? Time.zone.iso8601(written_at_) : Time.current.change(usec: 0)
    rescue ArgumentError
      return render json: { error: "writtenAt must be a time" }, status: :unprocessable_entity
    end

    slug = param(:slug).to_s
    repo = param(:repo).to_s
    # Required here, not on the model: audits imported before #179 carry none.
    return render json: { error: "repo must be given" }, status: :unprocessable_entity if repo == ""
    existing = Audit.find_by(repo: repo, slug: slug, written_at: written_at)
    if existing
      return render json: SAME_SECOND, status: :conflict unless written_at_
      return render json: stored(existing), status: :ok
    end

    # The body's, not params': the route's format: :json default outranks it there.
    format = request.request_parameters[:format].presence&.to_s || "md"
    audit = Audit.new(slug: slug, repo: repo, format: format, title: param(:title), written_at: written_at)
    return render json: { error: audit.errors.full_messages.join(", ") }, status: :unprocessable_entity unless audit.valid?

    audit.body = { io: StringIO.new(body), filename: audit.to_param, content_type: Audit::CONTENT_TYPES[format] }
    begin
      audit.save!
    rescue ActiveRecord::RecordNotUnique
      winner = Audit.find_by(repo: repo, slug: slug, written_at: written_at) or raise
      return render json: SAME_SECOND, status: :conflict unless written_at_
      return render json: stored(winner), status: :ok
    end
    render json: stored(audit), status: :created
  end

  private

  # What `create` answers for a stored report: where it is, and which pass of its audit it is.
  def stored(audit)
    ids = audit.passes.pluck(:id)
    { id: audit.to_param, url: "/audits/#{audit.to_param}", pass: ids.size - ids.index(audit.id), passes: ids.size }
  end
end
