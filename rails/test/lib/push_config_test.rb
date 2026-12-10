require "test_helper"

class PushConfigTest < ActiveSupport::TestCase
  test "vapid is nil until both keys are set, then the pair, trimmed, with a blank subject as none" do
    x = Rails.configuration.x.web_push
    was = [ x.public_key, x.private_key, x.subject ]
    x.public_key, x.private_key, x.subject = " PUBLIC\n", "  ", " "
    assert_nil PushConfig.vapid
    x.private_key = "PRIVATE"
    assert_equal({ public_key: "PUBLIC", private_key: "PRIVATE", subject: nil }, PushConfig.vapid)
    x.subject = "mailto:ops@example.com"
    assert_equal "mailto:ops@example.com", PushConfig.vapid[:subject]
  ensure
    x.public_key, x.private_key, x.subject = was
  end

  test "passes the push services browsers subscribe with" do
    %w[
      https://fcm.googleapis.com/fcm/send/abc:def https://updates.push.services.mozilla.com/wpush/v2/abc
      https://web.push.apple.com/abc https://wns2-by3p.notify.windows.com/w/?token=abc
    ].each { |endpoint| assert_nil PushConfig.endpoint_problem(endpoint), endpoint }
  end

  # The same list is in test/config/web-push.test.ts: these are the strings
  # WHATWG URL and Ruby's URI read differently, and both apps must refuse
  # every one.
  test "refuses anything that is not a plain https URL, whatever a URL parser would make of it" do
    [
      "not a url",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/x",
      "https://fcm.googleapis.com:443/x",
      "https://user@fcm.googleapis.com/x",
      "https://fcm.googleapis.com",
      "https://fcm.googleapis.com/fcm/send/a b",
      "https://fcm.googleapis.com/fcm/send/a|b",
      "https://fcm.googleapis.com/fcm/send/a%zz",
      "https://fcm.googleapis.com/fcm/send/a#b",
      "https://fcm.googleapis.com/fcm/send/a\nb",
      "https://FCM.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com./fcm/send/abc",
      "https://.push.apple.com/abc",
      "https://w\u00e9b.push.apple.com/abc"
    ].each do |endpoint|
      assert_equal "The subscription's endpoint is not a plain https URL.", PushConfig.endpoint_problem(endpoint), endpoint
      assert_nil PushConfig.endpoint_host(endpoint), endpoint
    end
  end

  test "names the host of a plain https endpoint" do
    assert_equal "web.push.apple.com", PushConfig.endpoint_host("https://web.push.apple.com/a%20b?c=d")
  end

  test "refuses a host that is not a push service, including one that only ends like one" do
    assert_equal "btwhooks.web is not a push service trailmap knows.", PushConfig.endpoint_problem("https://btwhooks.web/control")
    %w[https://evilfcm.googleapis.com.example.com/x https://evilpush.apple.com/x https://notfcm.googleapis.com/x].each do |endpoint|
      assert_includes PushConfig.endpoint_problem(endpoint), "is not a push service"
    end
  end

  P256DH = "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj4"
  AUTH = "kchDq80fpFl7OSEmUAM1vA"

  test "passes a P-256 public key and a 16-byte secret, padded or not" do
    assert_nil PushConfig.keys_problem(P256DH, AUTH)
    assert_nil PushConfig.keys_problem("#{P256DH}=", "#{AUTH}==")
  end

  # The same list is in test/config/web-push.test.ts.
  test "refuses a p256dh that is not a point on the curve" do
    [ "P256DH", "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj8", P256DH[1..], "#{P256DH}A", "#{P256DH}==", P256DH.sub("7", "/"), "A#{P256DH[1..]}" ].each do |p256dh|
      assert_equal "The subscription's p256dh is not a P-256 public key.", PushConfig.keys_problem(p256dh, AUTH), p256dh
    end
  end

  test "refuses an auth that is not 16 bytes of base64url" do
    [ "AUTH", AUTH[1..], "#{AUTH}A", "#{AUTH}=", AUTH.sub("7", "+") ].each do |auth|
      assert_equal "The subscription's auth is not a 16-byte secret.", PushConfig.keys_problem(P256DH, auth), auth
    end
  end

  test "respells a key as unpadded base64url with no stray bits" do
    assert_equal P256DH, PushConfig.key("#{P256DH}=", 87)
    assert_equal AUTH, PushConfig.key("#{AUTH}==", 22)
    assert_equal AUTH, PushConfig.key("#{AUTH[0, 21]}B", 22)
  end

  # The pair scripts/vapid-keys.sh writes is one both apps sign with: the gem
  # loads it and derives the same public key the browser subscribed with.
  test "loads a key pair made by scripts/vapid-keys.sh" do
    pair = `#{Rails.root.join("../scripts/vapid-keys.sh")}`.lines.to_h { |line| line.chomp.split("=", 2) }
    key = WebPush::VapidKey.from_keys(pair.fetch("VAPID_PUBLIC_KEY"), pair.fetch("VAPID_PRIVATE_KEY"))
    assert_equal pair["VAPID_PUBLIC_KEY"], key.public_key_for_push_header
    # The gem prints the scalar without its leading zero bytes (one key in 256
    # starts with 0x00), so compare the 32-byte numbers, not the strings.
    scalar = ->(b64) { Base64.urlsafe_decode64(b64.delete("=") + "=" * (-b64.delete("=").size % 4)).rjust(32, "\0".b) }
    assert_equal scalar.(pair["VAPID_PRIVATE_KEY"]), scalar.(key.private_key)
  end
end
