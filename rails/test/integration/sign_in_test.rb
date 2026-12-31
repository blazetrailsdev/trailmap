require "test_helper"

# Signing in through the whole application: Devise's routes, Warden and the
# session cookie. OmniAuth's test mode stands in for Authelia. The twin of
# test/requests/sign-in.test.ts.
class SignInTest < ActionDispatch::IntegrationTest
  START = "/users/auth/authelia"
  PRIVATE = "/ada/secrets"
  SETTINGS = { issuer: "https://auth.example.com", client_id: "trailmap", client_secret: "test",
               redirect_uri: "http://localhost/users/auth/authelia/callback" }.freeze

  setup do
    require_hub!
    # Drawing the routes is what tells OmniAuth its path, and Rails draws them lazily here.
    Rails.application.reload_routes_unless_loaded
    hub_repo!("secrets", login: "ada", visibility: "private")
    SETTINGS.each { |name, value| Rails.configuration.x.oidc.public_send(:"#{name}=", value) }
    OmniAuth.config.test_mode = true
    authelia_says("subject-1", "ada")
  end

  teardown do
    SETTINGS.each_key { |name| Rails.configuration.x.oidc.public_send(:"#{name}=", nil) }
    OmniAuth.config.test_mode = false
    ActionController::Base.allow_forgery_protection = false
  end

  # What Authelia answers with next.
  def authelia_says(uid, nickname)
    OmniAuth.config.mock_auth[:authelia] = OmniAuth::AuthHash.new(provider: "authelia", uid: uid, info: { nickname: nickname })
  end

  def sign_in(headers: {})
    post START, headers: headers
    assert_response :found
    get "#{START}/callback", headers: headers
  end

  def status_of(path, user = nil)
    get path, headers: user ? { "HTTP_REMOTE_USER" => user } : {}
    response.status
  end

  test "shows the owner their private repository, until they sign out" do
    assert_equal 404, status_of(PRIVATE)
    sign_in
    assert_equal 200, status_of(PRIVATE)
    assert_includes response.body, 'title="Signed in as ada"'
    assert_includes response.body, "Successfully authenticated from Authelia account."

    delete "/users/sign-out"
    assert_response :see_other
    assert_equal 404, status_of(PRIVATE)
  end

  test "Remote-User alone is the viewer only where sign-in is not set up" do
    assert_equal 404, status_of(PRIVATE, "ada")
    Rails.configuration.x.oidc.client_secret = " "
    assert_equal 200, status_of(PRIVATE, "ada")
    assert_not_includes response.body, "nav-user"
  end

  test "keeps one user per subject, and follows a renamed login" do
    sign_in
    authelia_says("subject-1", "ada-l")
    reset!
    sign_in
    assert_equal [ %w[authelia subject-1 ada-l] ], User.pluck(:provider, :uid, :login)
  end

  test "refuses a person Authelia gives no username for" do
    authelia_says("subject-1", nil)
    sign_in
    assert_redirected_to "/users/sign-in"
    follow_redirect!
    assert_response :ok
    assert_includes response.body, "Could not authenticate you from Authelia"
    assert_equal 0, User.count
  end

  test "returns to the page sign-in started on, and never to another site" do
    sign_in(headers: { "HTTP_REFERER" => "http://www.example.com/rfcs?status=draft" })
    assert_redirected_to "http://www.example.com/rfcs?status=draft"

    reset!
    post "#{START}?origin=#{CGI.escape("https://evil.example//evil.example/x")}"
    get "#{START}/callback"
    assert_equal "www.example.com", URI(response.location).host
  end

  test "ends the session when Authelia lets someone else through" do
    sign_in(headers: { "HTTP_REMOTE_USER" => "ada" })
    assert_equal 200, status_of(PRIVATE, "ada")
    assert_equal 404, status_of(PRIVATE, "grace")
    # Ended, not hidden. A page, because a 404 is an exception that writes no
    # cookie; the check runs again on every request until one does.
    assert_equal 200, status_of("/rfcs", "grace")
    assert_equal 404, status_of(PRIVATE, "ada")
  end

  test "has a page of its own, without the header bar" do
    assert_equal 200, status_of("/users/sign-in")
    assert_includes response.body, "Sign in with Authelia"
    assert_not_includes response.body, 'class="nav"'
  end

  test "does not start from a link" do
    assert_equal 404, status_of(START)
  end

  test "comes back to the sign-in page from a POST without the page's token" do
    OmniAuth.config.test_mode = false
    ActionController::Base.allow_forgery_protection = true
    post START
    assert_redirected_to "/users/sign-in"
    assert_equal 0, User.count
  end
end
