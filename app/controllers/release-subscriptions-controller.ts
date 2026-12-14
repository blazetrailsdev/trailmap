import { pushEndpointProblem, pushKey, pushKeysProblem, vapid } from "../../config/web-push.ts";
import { PushSubscription } from "../models/push-subscription.ts";
import { ApplicationController } from "./application-controller.ts";

/**
 * `/releases/subscription`: whether release events are pushed to this browser,
 * and the switch for it ("Notify me", release-notify.js).
 *
 * The browser subscribes with its push service and posts the subscription
 * here; `ReleaseEventsController` pushes to every stored one. Its door is the
 * page's (the app's Authelia).
 */
export class ReleaseSubscriptionsController extends ApplicationController {
  /** `GET ?digest=`: whether the subscription whose endpoint has this SHA-256 is stored. `{ subscribed }`. */
  async show(): Promise<void> {
    this.noStore();
    const digest = String(this.params.get("digest") ?? "");
    const subscribed = await PushSubscription.withDigest(vapid()?.publicKey ?? "", digest).isExists();
    await this.render({ json: { subscribed } });
  }

  /** `POST`: store the subscription in the body. `{ ok, message }`. */
  async create(): Promise<void> {
    const keys = vapid();
    if (keys?.subject == null) {
      return this._answer(false, "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set, so nothing can be pushed.", 503);
    }
    const [endpoint, p256dh, auth] = ["endpoint", "p256dh", "auth"].map((name) => this._text(name));
    if (!endpoint || !p256dh || !auth) return this._answer(false, "Give a subscription: endpoint, p256dh and auth.", 422);
    const problem = pushEndpointProblem(endpoint) ?? pushKeysProblem(p256dh, auth);
    if (problem !== null) return this._answer(false, problem, 422);
    await PushSubscription.subscribe({ endpoint, p256dh: pushKey(p256dh, 87), auth: pushKey(auth, 22) }, keys.publicKey);
    await this._answer(true, "This browser will be notified when a release needs you.", 200);
  }

  /** `DELETE`: forget the subscription whose endpoint is in the body. `{ ok, message }`, whether or not it was stored. */
  async destroy(): Promise<void> {
    await PushSubscription.where({ endpoint: this._text("endpoint") }).deleteAll();
    await this._answer(true, "This browser will not be notified about releases.", 200);
  }

  private _text(name: string): string {
    const value = this.params.get(name);
    return typeof value === "string" ? value.trim() : "";
  }

  private async _answer(ok: boolean, message: string, status: number): Promise<void> {
    this.noStore();
    await this.render({ json: { ok, message }, status });
  }
}
