require "test_helper"

class PushTestsControllerTest < ActionDispatch::IntegrationTest
  SUBSCRIPTION = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    p256dh: "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj4",
    auth: "kchDq80fpFl7OSEmUAM1vA"
  }.freeze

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

  # Run the block with the controller's sleep replaced: it records the seconds asked for and returns at once.
  def pausing
    slept = @slept = []
    sent = @sent
    PushTestsController.define_method(:sleep) { |seconds| slept << [ seconds, sent.size ] }
    yield
  ensure
    PushTestsController.remove_method(:sleep)
  end

  def answer = JSON.parse(response.body, symbolize_names: true)

  test "renders the buttons, the public key for the script, and never the private key" do
    get "/push-test"
    assert_response 200
    assert_includes response.body, 'data-public-key="PUBLICKEY-PUBLICKEY"'
    assert_includes response.body, 'data-deliver-path="/push-test"'
    %w[pushTestSubscribe pushTestUnsubscribe pushTestLocal pushTestSend pushTestSendLater pushTestReceived].each do |id|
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
    assert_equal [ 60, "high", 5, 5 ], sent.values_at(:ttl, :urgency, :open_timeout, :read_timeout)
    message = JSON.parse(sent[:message])
    assert_equal "trailmap", message["title"]
    assert_match(/\AA test notification, sent \d\d:\d\d:\d\d UTC\.\z/, message["body"])
    assert_equal "/push-test", message["url"]
  end

  test "signs as the site itself, as https, when no subject is set, and names the preview in the title" do
    Rails.configuration.x.preview.pr = "160"
    sending { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_equal "https://www.example.com", @sent.first[:vapid][:subject]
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

  test "refuses a key that cannot be encrypted to, as the subscription's fault and before anything is sent" do
    sending { post "/push-test", params: SUBSCRIPTION.merge(p256dh: "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj8"), as: :json }
    assert_response 422
    assert_equal({ ok: false, message: "The subscription's p256dh is not a P-256 public key." }, answer)
    sending { post "/push-test", params: SUBSCRIPTION.merge(auth: "AUTH"), as: :json }
    assert_response 422
    assert_equal "The subscription's auth is not a 16-byte secret.", answer[:message]
    assert_empty @sent
  end

  test "sends padded keys unpadded" do
    sending { post "/push-test", params: SUBSCRIPTION.merge(p256dh: "#{SUBSCRIPTION[:p256dh]}=", auth: "#{SUBSCRIPTION[:auth]}=="), as: :json }
    assert_equal SUBSCRIPTION.slice(:p256dh, :auth), @sent.first.slice(:p256dh, :auth)
  end

  test "refuses an endpoint a URL parser would repair, so both apps refuse the same ones" do
    sending { post "/push-test", params: SUBSCRIPTION.merge(endpoint: "https://fcm.googleapis.com/fcm/send/a b"), as: :json }
    assert_response 422
    assert_equal "The subscription's endpoint is not a plain https URL.", answer[:message]
    assert_empty @sent
  end

  test "waits a delay out on the server, then pushes" do
    pausing { sending { post "/push-test", params: SUBSCRIPTION.merge(delay: "5"), as: :json } }
    assert_response 200
    assert_equal [ [ 5, 0 ] ], @slept
    assert_equal 1, @sent.size
  end

  test "takes a delay of 10, the most allowed, and one with spaces around it" do
    pausing do
      [ "10", " 5 " ].each do |delay|
        sending { post "/push-test", params: SUBSCRIPTION.merge(delay: delay), as: :json }
        assert_response 200, delay
      end
    end
    assert_equal [ 10, 5 ], @slept.map(&:first)
    assert_equal 2, @sent.size
  end

  test "does not wait when no delay, or none at all, is asked for" do
    pausing do
      sending { post "/push-test", params: SUBSCRIPTION, as: :json }
      sending { post "/push-test", params: SUBSCRIPTION.merge(delay: "0"), as: :json }
    end
    assert_empty @slept
    assert_equal 2, @sent.size
  end

  test "refuses a delay that is not a whole number of seconds, 10 at most" do
    pausing do
      %w[11 99 100 -1 1.5 5s five].each do |delay|
        sending { post "/push-test", params: SUBSCRIPTION.merge(delay: delay), as: :json }
        assert_response 422, delay
        assert_equal "delay is a whole number of seconds, 10 at most.", answer[:message], delay
      end
    end
    assert_empty @slept
    assert_empty @sent
  end

  test "answers 410 when the push service says the subscription is gone" do
    gone = WebPush::ExpiredSubscription.new(Net::HTTPGone.new("1.1", "410", "Gone").tap { |r| r.instance_variable_set(:@read, true) }, "fcm.googleapis.com")
    sending(gone) { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 410
    assert_equal({ ok: false, message: "fcm.googleapis.com says this subscription is gone. Unsubscribe, then enable notifications again." }, answer)
  end

  test "answers 410 as well when the push service does not know the subscription (404)" do
    unknown = WebPush::InvalidSubscription.new(Net::HTTPNotFound.new("1.1", "404", "Not Found").tap { |r| r.instance_variable_set(:@read, true) }, "fcm.googleapis.com")
    sending(unknown) { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 410
    assert_equal "fcm.googleapis.com says this subscription is gone. Unsubscribe, then enable notifications again.", answer[:message]
  end

  test "answers 502 with the first line of any other failure" do
    error = RuntimeError.new("host: fcm.googleapis.com, #<Net::HTTPForbidden 403 Forbidden readbody=true>\nbody:\nnope")
    sending(error) { post "/push-test", params: SUBSCRIPTION, as: :json }
    assert_response 502
    assert_equal "The push to fcm.googleapis.com failed: host: fcm.googleapis.com, #<Net::HTTPForbidden 403 Forbidden readbody=true>", answer[:message]
  end
end
