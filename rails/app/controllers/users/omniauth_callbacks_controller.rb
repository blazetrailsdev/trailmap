# Where Authelia sends a person back to: one action, named after the provider
# (config/initializers/devise.rb).
class Users::OmniauthCallbacksController < Devise::OmniauthCallbacksController
  # OmniAuth calls this in place of a sign-in it refused, a POST with no token
  # included. It only redirects.
  skip_forgery_protection only: :failure

  def authelia
    user = User.from_omniauth(request.env["omniauth.auth"])
    if user.errors.any?
      set_flash_message(:alert, :failure, kind: "Authelia", reason: user.errors.full_messages.join(", "))
      return redirect_to(new_user_session_path)
    end

    # Back to the page they pressed "Sign in" on. Devise stores only the path,
    # so an `origin` naming another site cannot send them there.
    origin = request.env["omniauth.origin"].to_s
    store_location_for(:user, origin) if origin.present? && origin.exclude?(new_user_session_path)
    set_flash_message(:notice, :success, kind: "Authelia")
    sign_in_and_redirect(user, event: :authentication)
  end

  protected

  # Named here because Devise's own `new_session_path` exists only for a model
  # with a password.
  def after_omniauth_failure_path_for(_scope)
    new_user_session_path
  end
end
