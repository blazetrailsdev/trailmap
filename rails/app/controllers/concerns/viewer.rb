# Who is looking at the page: an Owner, or nil for nobody in particular.
#
# With an OpenID Connect client configured (lib/oidc.rb), it is whoever signed
# in through Devise, and `Remote-User` alone makes nobody a viewer. Without
# one, it is `Remote-User`, which Authelia's proxy sets, replacing whatever the
# client sent. Either way it is the Owner whose login is the person's Authelia
# username.
#
# The header is read as the rack key `HTTP_REMOTE_USER`: `REMOTE_USER` is a CGI
# variable, so `request.headers["Remote-User"]` looks up that name instead,
# which no proxy header ever sets.
module Viewer
  extend ActiveSupport::Concern

  included do
    before_action :end_another_persons_session
  end

  private

  def viewer
    return @viewer if defined?(@viewer)
    login = Oidc.configured? ? current_user&.login.to_s : remote_user
    @viewer = login.empty? ? nil : Owner.find_by_login(login)
  end

  def remote_user
    request.get_header("HTTP_REMOTE_USER").to_s.strip
  end

  # The session is trailmap's own cookie, so it outlives an Authelia sign-out:
  # without this, the next person to sign in to Authelia in that browser would
  # read trailmap as the last one.
  def end_another_persons_session
    return if !Oidc.configured? || remote_user.empty?
    sign_out(:user) if current_user && !current_user.login.casecmp?(remote_user)
  end
end
