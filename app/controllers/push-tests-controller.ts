import { ExpiredSubscription, InvalidSubscription, WebPush } from "@blazetrails/web-push";
import { pushEndpointHost, pushEndpointProblem, pushKey, pushKeysProblem, vapid } from "../../config/web-push.ts";
import { previewPr } from "../../config/preview.ts";
import { ApplicationController } from "./application-controller.ts";

/** How long a push service keeps an undelivered test notification, in seconds. */
const TTL = 60;

/**
 * How long to wait for the push service, to connect and then to answer, in
 * seconds. The push is sent inside the web request, and Net::HTTP's default
 * of 60 for each would hold that request for two minutes.
 */
const TIMEOUT = 5;

/** The longest `delay` a request may ask for, in seconds. */
const MAX_DELAY = 10;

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
 * A `delay` is waited out here, on the server, and never in the page: a phone
 * suspends a page's timers the moment its browser leaves the foreground, which
 * is exactly when a background push is being tested. It is waited inside the
 * request and not in a job on purpose: a preview runs no worker
 * (scripts/preview.sh), and this page has to work there (rails/DEVIATIONS.md).
 *
 * Its door is `/mail-test`'s (the app's Authelia), and not `LoopbackOnly`.
 */
export class PushTestsController extends ApplicationController {
  /** Wait `seconds` before pushing. A static so a test can replace it. */
  static pause = (seconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

  async show(): Promise<void> {
    await this.render({ locals: { publicKey: vapid()?.publicKey ?? null } });
  }

  /**
   * `POST /push-test`: push one notification to the subscription in the body.
   * `{ ok, message }`. Each answer is rendered where it is decided, with its
   * status as a literal, and each param is read by its literal name: a
   * workaround for the OpenAPI generator, which documents neither through a
   * helper (rails/DEVIATIONS.md; trails story
   * `openapi-status-and-params-through-a-private-helper`).
   */
  async deliver(): Promise<void> {
    this.noStore();
    const keys = vapid();
    if (keys === null) {
      const message = "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set, so nothing can be pushed.";
      await this.render({ json: { ok: false, message }, status: 503 });
      return;
    }
    const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
    const endpoint = text(this.params.get("endpoint"));
    const p256dh = text(this.params.get("p256dh"));
    const auth = text(this.params.get("auth"));
    if (!endpoint || !p256dh || !auth) {
      await this.render({ json: { ok: false, message: "Give a subscription: endpoint, p256dh and auth." }, status: 422 });
      return;
    }
    const problem = pushEndpointProblem(endpoint) ?? pushKeysProblem(p256dh, auth);
    if (problem !== null) {
      await this.render({ json: { ok: false, message: problem }, status: 422 });
      return;
    }
    const delay = text(this.params.get("delay"));
    if (delay && !(/^\d{1,2}$/.test(delay) && Number(delay) <= MAX_DELAY)) {
      await this.render({ json: { ok: false, message: `delay is a whole number of seconds, ${MAX_DELAY} at most.` }, status: 422 });
      return;
    }
    if (Number(delay) > 0) await PushTestsController.pause(Number(delay));
    const host = pushEndpointHost(endpoint)!;
    const pr = previewPr();
    const notification = JSON.stringify({
      title: pr === null ? "trailmap" : `trailmap#${pr} preview`,
      body: `A test notification, sent ${new Date().toISOString().slice(11, 19)} UTC.`,
      url: this.pushTestPath(),
    });
    // RFC 8292 wants a mailto: or https: subject, and Apple's push service
    // refuses any other. With none configured the site names itself, as
    // https even where this request arrived as http (local, or a proxy whose
    // forwarded scheme is not trusted).
    const subject = keys.subject ?? this.request.baseUrl.replace(/^http:/, "https:");
    try {
      await WebPush.payloadSend({
        message: notification,
        endpoint,
        p256dh: pushKey(p256dh, 87),
        auth: pushKey(auth, 22),
        vapid: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        ttl: TTL,
        urgency: "high",
        openTimeout: TIMEOUT,
        readTimeout: TIMEOUT,
      });
    } catch (error) {
      if (error instanceof ExpiredSubscription || error instanceof InvalidSubscription) {
        const message = `${host} says this subscription is gone. Unsubscribe, then enable notifications again.`;
        await this.render({ json: { ok: false, message }, status: 410 });
        return;
      }
      const cause = (error instanceof Error ? error.message : String(error)).split("\n")[0];
      await this.render({ json: { ok: false, message: `The push to ${host} failed: ${cause}` }, status: 502 });
      return;
    }
    const message = `${host} accepted the push. The notification should appear within a few seconds.`;
    await this.render({ json: { ok: true, message }, status: 200 });
  }
}
