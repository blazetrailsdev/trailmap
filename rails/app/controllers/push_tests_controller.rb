# `/push-test` — prove web push works, from this server to this browser. The
# page subscribes the browser (push-test.js, public/service-worker.js) and
# keeps the subscription itself; `POST /push-test` carries it back, and the
# server encrypts one notification to it and posts that to the browser's push
# service, synchronously. Nothing is stored. Its door is `/mail-test`'s.
class PushTestsController < ApplicationController
  # How long a push service keeps an undelivered test notification, in seconds.
  TTL = 60

  # How long to wait for the push service, to connect and then to answer, in
  # seconds. The push is sent inside the web request, and Net::HTTP's default
  # of 60 for each would hold that request for two minutes.
  TIMEOUT = 5

  # The longest `delay` a request may ask for, in seconds. It is waited out
  # here, on the server, and never in the page: a phone suspends a page's
  # timers the moment its browser leaves the foreground, which is exactly when
  # a background push is being tested. It is slept inside the request, and not
  # with `set(wait:)` on a job, on purpose: a preview runs no worker
  # (scripts/preview.sh), and this page has to work there (DEVIATIONS.md).
  MAX_DELAY = 10

  def show
    @public_key = PushConfig.vapid&.fetch(:public_key)
  end

  # `POST /push-test`: push one notification to the subscription in the body. `{ ok, message }`.
  def deliver
    keys = PushConfig.vapid
    if keys.nil?
      return answer(false, "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set, so nothing can be pushed.", :service_unavailable)
    end
    endpoint, p256dh, auth = %i[endpoint p256dh auth].map { |name| params[name].is_a?(String) ? params[name].strip : "" }
    if endpoint.empty? || p256dh.empty? || auth.empty?
      return answer(false, "Give a subscription: endpoint, p256dh and auth.", :unprocessable_entity)
    end
    problem = PushConfig.endpoint_problem(endpoint) || PushConfig.keys_problem(p256dh, auth)
    return answer(false, problem, :unprocessable_entity) if problem

    delay = params[:delay].is_a?(String) ? params[:delay].strip : ""
    unless delay.empty? || (delay.match?(/\A\d{1,2}\z/) && delay.to_i <= MAX_DELAY)
      return answer(false, "delay is a whole number of seconds, #{MAX_DELAY} at most.", :unprocessable_entity)
    end
    sleep(delay.to_i) if delay.to_i.positive?
    host = PushConfig.endpoint_host(endpoint)
    pr = helpers.preview_pr
    message = {
      title: pr ? "trailmap##{pr} preview" : "trailmap",
      body: "A test notification, sent #{Time.now.utc.strftime("%H:%M:%S")} UTC.",
      url: push_test_path
    }.to_json
    # RFC 8292 wants a mailto: or https: subject, and Apple's push service
    # refuses any other. With none configured the site names itself, as https
    # even where this request arrived as http (local, or a proxy whose
    # forwarded scheme is not trusted).
    subject = keys[:subject] || request.base_url.sub(/\Ahttp:/, "https:")
    begin
      WebPush.payload_send(
        message: message, endpoint: endpoint, p256dh: PushConfig.key(p256dh, 87), auth: PushConfig.key(auth, 22),
        vapid: { subject: subject, public_key: keys[:public_key], private_key: keys[:private_key] },
        ttl: TTL, urgency: "high", open_timeout: TIMEOUT, read_timeout: TIMEOUT
      )
    rescue WebPush::ExpiredSubscription, WebPush::InvalidSubscription
      return answer(false, "#{host} says this subscription is gone. Unsubscribe, then enable notifications again.", :gone)
    rescue StandardError => e
      return answer(false, "The push to #{host} failed: #{e.message.lines.first.to_s.chomp}", :bad_gateway)
    end
    answer(true, "#{host} accepted the push. The notification should appear within a few seconds.", :ok)
  end

  private
    def answer(ok, message, status)
      response.headers["Cache-Control"] = "no-store"
      render json: { ok: ok, message: message }, status: status
    end
end
