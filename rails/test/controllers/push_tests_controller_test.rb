require "test_helper"

class PushTestsControllerTest < ActionDispatch::IntegrationTest
  SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "P256DH", auth: "AUTH" }.freeze

  setup do
    @x = Rails.configuration.x.web_push
    @was = [ @x.public_key, @x.private_key, @x.subject, Rails.configuration.x.preview.pr ]
    @x.public_key = "PUBLICKEY-PUBLICKEY"
    @x.private_key = "PRIVATEKEY"
    @x.subject = nil
    @sent = []
  end

  teardown do
    @x.public_key, @x.private_key, @x.subject, Rails.configuration.x.preview.pr = @was
  end

  # Run the block with WebPush.payload_send replaced: it records its arguments and raises `error` if given.
  def sending(error = nil)
    sent = @sent
    original = WebPush.method(:payload_send)
    WebPush.define_singleton_method(:payload_send) do |**options|
      sent << options
      raise error if error
    end
    yield
  ensure
    WebPush.define_singleton_method(:payload_send, original)
  end

  def answer = JSON.parse(response.body, symbolize_names: true)

  test "renders the buttons, the public key for the script, and never the private key" do
    get "/push-test"
    assert_response 200
    assert_includes response.body, 'data-public-key="PUBLICKEY-PUBLICKEY"'
    assert_includes response.body, 'data-deliver-path="/push-test"'
    %w[pushTestSubscribe pushTestUnsubscribe pushTestLocal pushTestSend pushTestSendLater].each do |id|
      assert_includes response.body, %(id="#{id}")
    end
    assert_match(/src="[^"]*push-test[^"]*\.js"/, response.body)
    assert_not_includes response.body, "PRIVATEKEY"
  end

  test "says so when the VAPID keys are not set" do
    @x.private_key = nil
    get "/push-test"
    assert_includes response.body, 'data-public-key=""'
    assert_includes response.body, "<code>VAPID_PRIVATE_KEY</code> are not set"
  end

  test "pushes one notification to the posted subscription, signed with the VAPID pair" do
    @x.subject = "mailto:ops@example.com"
    sending { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 200
    assert_equal({ ok: true, message: "fcm.googleapis.com accepted the push. The notification should appear within a few seconds." }, answer)
    assert_equal 1, @sent.size
    sent = @sent.first
    assert_equal SUBSCRIPTION, sent.slice(:endpoint, :p256dh, :auth)
    assert_equal({ subject: "mailto:ops@example.com", public_key: "PUBLICKEY-PUBLICKEY", private_key: "PRIVATEKEY" }, sent[:vapid])
    assert_equal [ 60, "high" ], sent.values_at(:ttl, :urgency)
    message = JSON.parse(sent[:message])
    assert_equal "trailmap", message["title"]
    assert_match(/\AA test notification, sent \d\d:\d\d:\d\d UTC\.\z/, message["body"])
    assert_equal "/push-test", message["url"]
  end

  test "signs as the site itself when no subject is set, and names the preview in the title" do
    Rails.configuration.x.preview.pr = "160"
    sending { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_equal "http://www.example.com", @sent.first[:vapid][:subject]
    assert_equal "trailmap#160 preview", JSON.parse(@sent.first[:message])["title"]
  end

  test "refuses without VAPID keys, before anything is sent" do
    @x.public_key = nil
    sending { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 503
    assert_equal({ ok: false, message: "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set, so nothing can be pushed." }, answer)
    assert_empty @sent
  end

  test "refuses an incomplete subscription" do
    sending { post "/push-test", params: SUBSCRIPTION.merge(auth: " "), as: :json }
    assert_response 422
    assert_equal "Give a subscription: endpoint, p256dh and auth.", answer[:message]
    assert_empty @sent
  end

  test "refuses an endpoint that is not a push service, so the page cannot be aimed at another host" do
    sending { post "/push-test", params: SUBSCRIPTION.merge(endpoint: "https://btwhooks.web/control"), as: :json }
    assert_response 422
    assert_equal "btwhooks.web is not a push service trailmap knows.", answer[:message]
    assert_empty @sent
  end

  test "answers 410 when the push service says the subscription is gone" do
    gone = WebPush::ExpiredSubscription.new(Net::HTTPGone.new("1.1", "410", "Gone").tap { |r| r.instance_variable_set(:@read, true) }, "fcm.googleapis.com")
    sending(gone) { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 410
    assert_equal({ ok: false, message: "fcm.googleapis.com says this subscription is gone. Unsubscribe, then enable notifications again." }, answer)
  end

  test "answers 502 with the first line of any other failure" do
    error = RuntimeError.new("host: fcm.googleapis.com, #<Net::HTTPForbidden 403 Forbidden readbody=true>\nbody:\nnope")
    sending(error) { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 502
    assert_equal "The push to fcm.googleapis.com failed: host: fcm.googleapis.com, #<Net::HTTPForbidden 403 Forbidden readbody=true>", answer[:message]
  end
end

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

  test "refuses anything that is not a plain https URL" do
    assert_equal "The subscription's endpoint is not a URL.", PushConfig.endpoint_problem("not a url")
    %w[http://fcm.googleapis.com/fcm/send/abc https://fcm.googleapis.com:8443/x https://user@fcm.googleapis.com/x].each do |endpoint|
      assert_equal "The subscription's endpoint is not a plain https URL.", PushConfig.endpoint_problem(endpoint)
    end
  end

  test "refuses a host that is not a push service, including one that only ends like one" do
    assert_equal "btwhooks.web is not a push service trailmap knows.", PushConfig.endpoint_problem("https://btwhooks.web/control")
    %w[https://evilfcm.googleapis.com.example.com/x https://evilpush.apple.com/x https://notfcm.googleapis.com/x].each do |endpoint|
      assert_includes PushConfig.endpoint_problem(endpoint), "is not a push service"
    end
  end

  # The pair scripts/vapid-keys.sh writes is one both apps sign with: the gem
  # loads it and derives the same public key the browser subscribed with.
  test "loads a key pair made by scripts/vapid-keys.sh" do
    pair = `#{Rails.root.join("../scripts/vapid-keys.sh")}`.lines.to_h { |line| line.chomp.split("=", 2) }
    key = WebPush::VapidKey.from_keys(pair.fetch("VAPID_PUBLIC_KEY"), pair.fetch("VAPID_PRIVATE_KEY"))
    assert_equal pair["VAPID_PUBLIC_KEY"], key.public_key_for_push_header
    assert_equal pair["VAPID_PRIVATE_KEY"], key.private_key.delete("=")
  end
end
