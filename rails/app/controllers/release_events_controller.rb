# `POST /releases/events` — ringo's release runner says a release needs its
# operator: `{ kind: "npm-auth" | "ready-to-merge", version, url }`. Every
# subscribed browser is pushed a notification that opens `url`. Loopback only.
# The pushes are jobs, one per subscription, so the answer is 202 `{ queued }`.
class ReleaseEventsController < ApiController
  # The notification, and how many seconds a push service keeps it for a browser that is away.
  KINDS = {
    # npm's approval link expires in minutes: a later delivery would open a dead page.
    "npm-auth" => { title: "Approve npm publish", body: "v%s is waiting for you on npm. The link expires in minutes.", ttl: 600 },
    "ready-to-merge" => { title: "Ready to merge", body: "The release PR for v%s is ready to merge.", ttl: 86_400 }
  }.freeze

  # The trails app's VERSION_RE (app/models/release.ts).
  VERSION = /\A\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\z/

  def create
    kind, version, url = %i[kind version url].map { |name| params[name].is_a?(String) ? params[name] : "" }
    event = KINDS[kind]
    return refuse("kind must be one of #{KINDS.keys.join(", ")}", :unprocessable_entity) if event.nil?
    return refuse("version must be a release version", :unprocessable_entity) unless version.match?(VERSION)
    return refuse("url must be an https URL", :unprocessable_entity) unless url.match?(%r{\Ahttps://[!-.0-~]+/[!-~]*\z})
    keys = PushConfig.vapid
    return refuse("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set", :service_unavailable) unless keys&.fetch(:subject)

    notification = { title: event[:title], body: format(event[:body], version), url: url }.to_json
    ids = PushSubscription.signed_by(keys[:public_key]).ids
    ids.each { |id| ReleasePushJob.perform_later(id, notification, event[:ttl]) }
    render json: { queued: ids.size }, status: :accepted
  end

  private
    def refuse(error, status)
      render json: { error: error }, status: status
    end
end
