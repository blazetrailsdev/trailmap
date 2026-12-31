# trailmap's OpenID Connect client at Authelia, which Devise signs people in
# through (config/initializers/devise.rb, docs/deploy.md "Signing in").
#
# The `OIDC_*` variables are read once, into `config.x.oidc`
# (config/application.rb), and this is their only reader. All four or none:
# with any of them blank there is no sign-in, and `Remote-User` names the
# viewer (app/controllers/concerns/viewer.rb).
module Oidc
  SETTINGS = %i[issuer client_id client_secret redirect_uri].freeze

  def self.settings
    SETTINGS.index_with { |name| Rails.configuration.x.oidc.public_send(name).to_s.strip }
  end
  private_class_method :settings

  # Whether all four settings are present, and so whether people can sign in.
  def self.configured?
    settings.values.none?(&:empty?)
  end

  # The client. Raises when any of its settings is unset or blank: ask
  # `configured?` first.
  def self.client
    raise "Sign-in is not configured: set all four OIDC_* settings (docs/deploy.md)" unless configured?
    settings
  end
end
