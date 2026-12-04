require "base64"
require "openssl"

# Web push: the application server's VAPID identity, and which push services
# it will post to. The trails app's config/web-push.ts.
module PushConfig
  # The push services a subscription's endpoint may name: Chrome and every
  # Chromium browser (FCM), Firefox, Safari and Edge. The endpoint arrives from
  # the browser and the server POSTs to it, so without this list the page would
  # post to any URL its visitor typed. A leading dot matches any subdomain.
  HOSTS = %w[fcm.googleapis.com updates.push.services.mozilla.com .push.apple.com .notify.windows.com].freeze

  # The VAPID identity, or nil when either key is unset or blank.
  def self.vapid
    x = Rails.configuration.x.web_push
    public_key, private_key, subject = [ x.public_key, x.private_key, x.subject ].map { |value| value.to_s.strip }
    return nil if public_key.empty? || private_key.empty?
    { public_key: public_key, private_key: private_key, subject: subject.presence }
  end

  # A plain https URL, as a pattern and not a parser's opinion: lower-case
  # ASCII host, no port, no userinfo, no fragment, and a path of RFC 3986
  # characters. Ruby's URI and the WHATWG URL the trails app would parse with
  # disagree about what a URL is, and the two apps must refuse the same
  # endpoints, so both match these characters and neither asks its parser.
  ENDPOINT = %r{\Ahttps://([a-z0-9-]+(?:\.[a-z0-9-]+)*)/(?:[A-Za-z0-9._~!$&'()*+,;=:@/?-]|%[0-9A-Fa-f]{2})*\z}

  # The host of a plain https `endpoint`, or nil when it is not one.
  def self.endpoint_host(endpoint)
    ENDPOINT.match(endpoint)&.[](1)
  end

  # Why `endpoint` cannot be pushed to, or nil when it can.
  def self.endpoint_problem(endpoint)
    host = endpoint_host(endpoint)
    return "The subscription's endpoint is not a plain https URL." if host.nil?
    known = HOSTS.any? { |name| name.start_with?(".") ? host.end_with?(name) : host == name }
    known ? nil : "#{host} is not a push service trailmap knows."
  end

  # Why a subscription's keys cannot be encrypted to, or nil when they can:
  # `p256dh` is the browser's P-256 public key (65 bytes) and `auth` its
  # 16-byte secret, both base64url. Checked before WebPush.payload_send,
  # because a bad key fails inside its encryption with whatever OpenSSL says,
  # which is neither a push service's failure (502) nor the trails app's words.
  def self.keys_problem(p256dh, auth)
    point = key_bytes(p256dh, 87)
    return "The subscription's p256dh is not a P-256 public key." unless point && on_curve?(point)
    return "The subscription's auth is not a 16-byte secret." unless key_bytes(auth, 22)
    nil
  end

  # A key `keys_problem` passed, as unpadded base64url with no stray bits: the
  # one spelling every decoder reads the same way.
  def self.key(value, chars)
    Base64.urlsafe_encode64(key_bytes(value, chars), padding: false)
  end

  # base64url of exactly `chars` characters, with or without its padding.
  def self.key_bytes(value, chars)
    body = value[0, chars].to_s
    return nil unless [ body, body + "=" * (-chars % 4) ].include?(value) && body.length == chars && body.match?(/\A[A-Za-z0-9_-]+\z/)
    body.tr("-_", "+/").unpack1("m")
  end
  private_class_method :key_bytes

  # Whether `point` is an uncompressed point on P-256.
  def self.on_curve?(point)
    return false unless point.bytesize == 65 && point.getbyte(0) == 4
    group = OpenSSL::PKey::EC::Group.new("prime256v1")
    OpenSSL::PKey::EC::Point.new(group, OpenSSL::BN.new(point, 2)).on_curve?
  rescue OpenSSL::PKey::EC::Point::Error
    false
  end
  private_class_method :on_curve?
end
