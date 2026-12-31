require "devise/orm/active_record"
require "oidc"

# Devise signs people in through Authelia's OpenID Connect provider and no
# other way: `User` is `omniauthable` only, so there is no password here.
#
# The suite registers a client of its own, so the routes and the middleware
# are there to test. It never calls the provider (OmniAuth's test mode).
client = Oidc.client if Oidc.configured?
client ||= { issuer: "https://auth.example.com", client_id: "trailmap", client_secret: "test", redirect_uri: "http://localhost/users/auth/authelia/callback" } if Rails.env.test?

if client.nil? && Oidc::SETTINGS.any? { |name| Rails.configuration.x.oidc.public_send(name).present? }
  Rails.logger.warn("Only some of the OIDC_* settings are set, so nobody can sign in (see docs/deploy.md)")
end

Devise.setup do |config|
  # As `devise:install` writes them: Turbo follows a redirect from a DELETE
  # only when it is a 303, and renders a refused form only when it is a 422.
  config.responder.error_status = :unprocessable_content
  config.responder.redirect_status = :see_other

  if client
    # Never the request's Host header, which the client chooses.
    OmniAuth.config.full_host = URI(client[:redirect_uri]).origin
    config.omniauth :openid_connect, {
      # Names the routes, the callback action and `User#provider`.
      name: :authelia,
      issuer: client[:issuer],
      # Asked for on the first sign-in, not at boot.
      discovery: true,
      client_signing_alg: :RS256,
      pkce: true,
      # `profile` is where `preferred_username`, the Authelia login, comes from.
      scope: %i[openid profile],
      # How `dokku sso:oidc:add-client` registers a client: the secret in the body.
      client_auth_method: :client_secret_post,
      client_options: { identifier: client[:client_id], secret: client[:client_secret], redirect_uri: client[:redirect_uri] }
    }
  end
end
