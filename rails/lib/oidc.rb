# trailmap's OpenID Connect client at Authelia, which Devise signs people in
# through (config/initializers/devise.rb, docs/deploy.md "Signing in").
#
# The `OIDC_*` variables are read once, into `config.x.oidc`
# (config/application.rb), and this is their only reader. All four or none:
# with any of them blank there is no sign-in, and `Remote-User` names the
# viewer (app/controllers/concerns/viewer.rb).
module Oidc
  SETTINGS = %i[issuer client_id client_secret redirect_uri].freeze

  # The client's settings, or nil when any of the four is unset or blank.
  def self.client
    settings = SETTINGS.index_with { |name| Rails.configuration.x.oidc.public_send(name).to_s.strip }
    settings unless settings.value?("")
  end
end
