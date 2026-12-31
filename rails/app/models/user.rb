# A person who has signed in through Authelia, and so Devise's `user` scope.
#
# `uid` is the provider's stable subject and the key. `login` is their Authelia
# username, refreshed on every sign-in because it can be renamed. It is what
# matches them to an Owner, as `Remote-User` does (concerns/viewer.rb).
#
# No password and no email: Authelia keeps both.
class User < Hub
  devise :omniauthable

  validates :provider, presence: true
  validates :uid, presence: true, uniqueness: { scope: :provider }
  validates :login, presence: true

  # The user an auth hash names, created or renamed to match it; unsaved, with
  # errors, when it has no username.
  def self.from_omniauth(auth)
    find_or_initialize_by(provider: auth.provider, uid: auth.uid).tap { |user| user.update(login: auth.info.nickname.to_s) }
  end
end
