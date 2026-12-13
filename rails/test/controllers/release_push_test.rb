require "test_helper"

class ReleasePushTest < ActionDispatch::IntegrationTest
  include ActiveJob::TestHelper

  SUBSCRIPTION = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    p256dh: "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj4",
    auth: "kchDq80fpFl7OSEmUAM1vA"
  }.freeze
  DIGEST = "4e9bdab8bbe7189c00aebb0922fc49fe40e00594c400f3e1b5dcf97a35c79f85"
  EVENT = { kind: "npm-auth", version: "0.1.0-alpha0.13", url: "https://www.npmjs.com/auth/cli/3b9e-77" }.freeze

  setup do
    require_hub!
    PushSubscription.delete_all
    @x = Rails.configuration.x.web_push
    @was = [ @x.public_key, @x.private_key, @x.subject ]
    @x.public_key, @x.private_key, @x.subject = "PUBLICKEY", "PRIVATEKEY", "mailto:ops@example.com"
    @sent = []
  end

  teardown do
    @x.public_key, @x.private_key, @x.subject = @was if @x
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

  def event(params = {}, headers = LOOPBACK) = post("/releases/events", params: EVENT.merge(params), headers: headers, as: :json)

  def stored!(public_key = "PUBLICKEY")
    PushSubscription.subscribe(SUBSCRIPTION, public_key)
    PushSubscription.find_by!(endpoint: SUBSCRIPTION[:endpoint])
  end

  test "refuses an event from anything but loopback, a browser's write included" do
    [ {}, LOOPBACK.merge("X-Forwarded-For" => "203.0.113.7"), LOOPBACK.merge("Origin" => "null") ].each do |headers|
      event({}, headers)
      assert_response 404
      assert_equal({ error: "not_found" }, answer)
    end
  end

  test "refuses an unknown kind, a version that is not one, and a url that is not https" do
    event(kind: "published")
    assert_response 422
    assert_equal "kind must be one of npm-auth, ready-to-merge", answer[:error]
    event(version: "latest")
    assert_response 422
    assert_equal "version must be a release version", answer[:error]
    [ "", "javascript:alert(1)", "http://www.npmjs.com/x", "https:///x", "https://a.com/ ", "https://a.com/\u00a0", "https://a.com/\u00e9", "https://a.com/\n" ].each do |url|
      event(url: url)
      assert_response 422
      assert_equal "url must be an https URL", answer[:error]
    end
  end

  test "says so when the server cannot sign a push" do
    @x.subject = nil
    event
    assert_response 503
    post "/releases/subscription", params: SUBSCRIPTION, as: :json
    assert_response 503
  end

  test "keeps a subscription out of the request log" do
    filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
    assert_equal({ endpoint: "[FILTERED]", p256dh: "[FILTERED]", auth: "[FILTERED]", author: "dean" }, filter.filter(SUBSCRIPTION.merge(author: "dean")))
  end

  test "stores a subscription once, says it is stored, and forgets it" do
    get "/releases/subscription", params: { digest: DIGEST }
    assert_equal({ subscribed: false }, answer)
    post "/releases/subscription", params: SUBSCRIPTION.merge(auth: "#{SUBSCRIPTION[:auth]}=="), as: :json
    assert answer[:ok]
    post "/releases/subscription", params: SUBSCRIPTION, as: :json
    assert_response 200
    assert_equal [ [ *SUBSCRIPTION.values, "PUBLICKEY" ] ], PushSubscription.pluck(:endpoint, :p256dh, :auth, :public_key)
    get "/releases/subscription", params: { digest: DIGEST }
    assert_equal({ subscribed: true }, answer)

    delete "/releases/subscription", params: { endpoint: SUBSCRIPTION[:endpoint] }, as: :json
    assert answer[:ok]
    assert_equal 0, PushSubscription.count
  end

  test "does not count a subscription made with another VAPID key" do
    stored!("OLDKEY")
    get "/releases/subscription", params: { digest: DIGEST }
    assert_equal({ subscribed: false }, answer)
    event
    assert_response 202
    assert_equal({ queued: 0 }, answer)
  end

  test "finds a subscription by its signer and its endpoint's digest" do
    id = stored!.id
    PushSubscription.subscribe(SUBSCRIPTION.merge(endpoint: "#{SUBSCRIPTION[:endpoint]}2"), "OLDKEY")
    assert_equal [ id ], PushSubscription.signed_by("PUBLICKEY").ids
    assert_equal [ id ], PushSubscription.with_digest("PUBLICKEY", DIGEST).ids
    assert_empty PushSubscription.with_digest("OLDKEY", DIGEST)
  end

  test "refuses an endpoint that is not a push service" do
    post "/releases/subscription", params: SUBSCRIPTION.merge(endpoint: "https://btwhooks.web/control"), as: :json
    assert_response 422
    assert_equal "btwhooks.web is not a push service trailmap knows.", answer[:message]
    assert_equal 0, PushSubscription.count
  end

  test "pushes to every subscription, opening the event's url" do
    stored!
    PushSubscription.subscribe(SUBSCRIPTION.merge(endpoint: "#{SUBSCRIPTION[:endpoint]}2"), "PUBLICKEY")
    sending { perform_enqueued_jobs { event } }
    assert_response 202
    assert_equal({ queued: 2 }, answer)
    assert_equal 2, @sent.size
    sent = @sent.first
    assert_equal SUBSCRIPTION, sent.slice(:endpoint, :p256dh, :auth)
    assert_equal({ subject: "mailto:ops@example.com", public_key: "PUBLICKEY", private_key: "PRIVATEKEY" }, sent[:vapid])
    assert_equal [ 600, "high" ], sent.values_at(:ttl, :urgency)
    assert_equal({ "title" => "Approve npm publish", "body" => "v0.1.0-alpha0.13 is waiting for you on npm. The link expires in minutes.", "url" => EVENT[:url] },
                 JSON.parse(sent[:message]))
  end

  test "deletes a subscription the push service says is gone, and skips one already deleted" do
    [ [ WebPush::ExpiredSubscription, Net::HTTPGone ], [ WebPush::InvalidSubscription, Net::HTTPNotFound ] ].each do |error, http|
      id = stored!.id
      response = http.new("1.1", "410", "Gone").tap { |r| r.instance_variable_set(:@read, true) }
      sending(error.new(response, "fcm.googleapis.com")) { 2.times { ReleasePushJob.perform_now(id, "{}", 600) } }
      assert_equal 0, PushSubscription.count
    end
    assert_equal 2, @sent.size
  end

  test "skips a subscription made with another VAPID key than it would sign with" do
    id = stored!.id
    @x.public_key = "NEWKEY"
    sending { ReleasePushJob.perform_now(id, "{}", 600) }
    assert_empty @sent
    assert_equal 1, PushSubscription.count
  end

  test "keeps the subscription and retries on any other failure" do
    id = stored!.id
    assert_enqueued_with(job: ReleasePushJob) do
      sending(RuntimeError.new("connection refused")) { ReleasePushJob.perform_now(id, "{}", 600) }
    end
    assert_equal 1, PushSubscription.count
  end
end
