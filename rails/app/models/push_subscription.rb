# A browser that asked the trails app's `/releases` to notify it.
#
# `public_key` is the VAPID key it subscribed with. A push service refuses a
# push signed with any other, and the hub is read by more than one signer (the
# trails app, a preview's clone), so every read goes through `signed_by`.
class PushSubscription < Hub
  # The subscriptions `public_key`'s owner can push to.
  scope :signed_by, ->(public_key) { where(public_key: public_key) }

  # The `signed_by` one whose endpoint has this SHA-256, in hex: an endpoint is
  # a secret, and a digest can go in a URL.
  scope :with_digest, ->(public_key, digest) { signed_by(public_key).where("encode(sha256(convert_to(endpoint, 'UTF8')), 'hex') = ?", digest) }

  # Store a subscription, or its new keys when the endpoint is already stored.
  def self.subscribe(keys, public_key)
    upsert({ **keys, public_key: public_key }, unique_by: :endpoint)
  end
end
