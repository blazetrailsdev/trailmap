require "test_helper"

class UserTest < ActiveSupport::TestCase
  setup { require_hub! }

  def auth(uid, nickname) = OmniAuth::AuthHash.new(provider: "authelia", uid: uid, info: { nickname: nickname })

  test "from_omniauth creates a person once per subject, and follows a renamed login" do
    ada = User.from_omniauth(auth("subject-1", "ada"))
    assert_equal ada, User.from_omniauth(auth("subject-1", "ada-l"))
    assert_not_equal ada, User.from_omniauth(auth("subject-2", "grace"))
    assert_equal [ %w[subject-1 ada-l], %w[subject-2 grace] ], User.order(:uid).pluck(:uid, :login)
  end

  test "from_omniauth answers an unsaved user with errors when there is no username" do
    user = User.from_omniauth(auth("subject-1", nil))
    assert_not user.persisted?
    assert_equal [ "Login can't be blank" ], user.errors.full_messages
    assert_equal 0, User.count
  end
end
