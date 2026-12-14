# `/releases/subscription`: whether release events are pushed to this browser,
# and the switch for it. The browser subscribes with its push service and posts
# the subscription here; ReleaseEventsController pushes to every stored one.
# The page with the switch is the trails app's alone (DEVIATIONS.md).
class ReleaseSubscriptionsController < ApplicationController
  before_action { response.headers["Cache-Control"] = "no-store" }

  # `GET ?digest=`: whether the subscription whose endpoint has this SHA-256 is stored. `{ subscribed }`.
  def show
    public_key = PushConfig.vapid&.fetch(:public_key)
    render json: { subscribed: PushSubscription.with_digest(public_key.to_s, params[:digest].to_s).exists? }
  end

  # `POST`: store the subscription in the body. `{ ok, message }`.
  def create
    keys = PushConfig.vapid
    unless keys&.fetch(:subject)
      return answer(false, "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set, so nothing can be pushed.", :service_unavailable)
    end
    endpoint, p256dh, auth = %i[endpoint p256dh auth].map { |name| text(name) }
    if endpoint.empty? || p256dh.empty? || auth.empty?
      return answer(false, "Give a subscription: endpoint, p256dh and auth.", :unprocessable_entity)
    end
    problem = PushConfig.endpoint_problem(endpoint) || PushConfig.keys_problem(p256dh, auth)
    return answer(false, problem, :unprocessable_entity) if problem

    PushSubscription.subscribe({ endpoint: endpoint, p256dh: PushConfig.key(p256dh, 87), auth: PushConfig.key(auth, 22) }, keys[:public_key])
    answer(true, "This browser will be notified when a release needs you.", :ok)
  end

  # `DELETE`: forget the subscription whose endpoint is in the body. `{ ok, message }`, whether or not it was stored.
  def destroy
    PushSubscription.where(endpoint: text(:endpoint)).delete_all
    answer(true, "This browser will not be notified about releases.", :ok)
  end

  private
    def text(name) = params[name].is_a?(String) ? params[name].strip : ""

    def answer(ok, message, status)
      render json: { ok: ok, message: message }, status: status
    end
end
