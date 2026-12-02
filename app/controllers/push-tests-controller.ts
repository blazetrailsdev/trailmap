import { ExpiredSubscription, InvalidSubscription, WebPush } from "@blazetrails/web-push";
import { pushEndpointProblem, vapid } from "../../config/web-push.ts";
import { previewPr } from "../../config/preview.ts";
import { ApplicationController } from "./application-controller.ts";

/** How long a push service keeps an undelivered test notification, in seconds. */
const TTL = 60;

/**
 * `/push-test` — prove web push works, from this server to this browser.
 *
 * The page subscribes the browser (`push-test.js`, `public/service-worker.js`)
 * and keeps the subscription itself; `POST /push-test` carries it back, and
 * the server encrypts one notification to it and posts that to the browser's
 * push service, synchronously, so the page can say what the service answered.
 * Nothing is stored: there is no subscriptions table to copy into a preview
 * or to push to by accident.
 *
 * Its door is `/mail-test`'s (the app's Authelia), and not `LoopbackOnly`.
 */
export class PushTestsController extends ApplicationController {
  async show(): Promise<void> {
    await this.render({ locals: { publicKey: vapid()?.publicKey ?? null } });
  }

  /** `POST /push-test`: push one notification to the subscription in the body. `{ ok, message }`. */
  async deliver(): Promise<void> {
    const keys = vapid();
    if (keys === null) {
      await this._answer(false, "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set, so nothing can be pushed.", 503);
      return;
    }
    const [endpoint, p256dh, auth] = ["endpoint", "p256dh", "auth"].map((name) => {
      const value = this.params.get(name);
      return typeof value === "string" ? value.trim() : "";
    }) as [string, string, string];
    if (!endpoint || !p256dh || !auth) {
      await this._answer(false, "Give a subscription: endpoint, p256dh and auth.", 422);
      return;
    }
    const problem = pushEndpointProblem(endpoint);
    if (problem !== null) {
      await this._answer(false, problem, 422);
      return;
    }
    const host = new URL(endpoint).hostname;
    const pr = previewPr();
    const message = JSON.stringify({
      title: pr === null ? "trailmap" : `trailmap#${pr} preview`,
      body: `A test notification, sent ${new Date().toISOString().slice(11, 19)} UTC.`,
      url: this.pushTestPath(),
    });
    try {
      await WebPush.payloadSend({
        message,
        endpoint,
        p256dh,
        auth,
        vapid: { subject: keys.subject ?? this.request.baseUrl, publicKey: keys.publicKey, privateKey: keys.privateKey },
        ttl: TTL,
        urgency: "high",
      });
    } catch (error) {
      if (error instanceof ExpiredSubscription || error instanceof InvalidSubscription) {
        await this._answer(false, `${host} says this subscription is gone. Unsubscribe, then enable notifications again.`, 410);
        return;
      }
      const cause = (error instanceof Error ? error.message : String(error)).split("\n")[0];
      await this._answer(false, `The push to ${host} failed: ${cause}`, 502);
      return;
    }
    await this._answer(true, `${host} accepted the push. The notification should appear within a few seconds.`, 200);
  }

  private async _answer(ok: boolean, message: string, status: number): Promise<void> {
    this.noStore();
    await this.render({ json: { ok, message }, status });
  }
}
