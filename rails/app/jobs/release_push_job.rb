# Push one release notification to one subscription. `notification` is the JSON
# public/service-worker.js reads, and `ttl` how many seconds the push service
# keeps it for a browser that is away. A subscription the push service says is
# gone is deleted, and one the server's key no longer signs for is skipped. Any
# other failure is retried, then mailed.
class ReleasePushJob < ApplicationJob
  # How long to wait for the push service, to connect and then to answer, in seconds.
  TIMEOUT = 5

  retry_on StandardError, wait: 5.seconds, attempts: 3

  def perform(subscription_id, notification, ttl)
    keys = PushConfig.vapid
    raise "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set" unless keys&.fetch(:subject)

    subscription = PushSubscription.signed_by(keys[:public_key]).find_by(id: subscription_id)
    return if subscription.nil?

    WebPush.payload_send(
      message: notification, endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.auth,
      vapid: keys, ttl: ttl, urgency: "high", open_timeout: TIMEOUT, read_timeout: TIMEOUT
    )
  rescue WebPush::ExpiredSubscription, WebPush::InvalidSubscription
    subscription.destroy!
  end
end
