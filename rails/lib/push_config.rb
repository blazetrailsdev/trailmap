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

  # Why `endpoint` cannot be pushed to, or nil when it can.
  def self.endpoint_problem(endpoint)
    uri = begin
      URI.parse(endpoint)
    rescue URI::InvalidURIError
      nil
    end
    return "The subscription's endpoint is not a URL." if uri.nil? || uri.scheme.nil?
    unless uri.is_a?(URI::HTTPS) && uri.port == 443 && uri.userinfo.nil? && uri.host.present?
      return "The subscription's endpoint is not a plain https URL."
    end
    host = uri.host.downcase
    known = HOSTS.any? { |name| name.start_with?(".") ? host.end_with?(name) : host == name }
    known ? nil : "#{host} is not a push service trailmap knows."
  end
end
