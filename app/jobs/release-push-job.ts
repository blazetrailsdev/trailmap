import { Duration } from "@blazetrails/activesupport";
import { ExpiredSubscription, InvalidSubscription, WebPush } from "@blazetrails/web-push";
import { vapid } from "../../config/web-push.ts";
import { PushSubscription } from "../models/push-subscription.ts";
import { ApplicationJob } from "./application-job.ts";

/** How long to wait for the push service, to connect and then to answer, in seconds. */
const TIMEOUT = 5;

/**
 * Push one release notification to one subscription. `notification` is the
 * JSON `public/service-worker.js` reads, and `ttl` how many seconds the push
 * service keeps it for a browser that is away. A subscription the push service
 * says is gone is deleted, and one the server's key no longer signs for is
 * skipped. Any other failure is retried, then mailed.
 */
export class ReleasePushJob extends ApplicationJob {
  static {
    this.retryOn(Error, { wait: Duration.seconds(5), attempts: 3 });
  }

  async perform(subscriptionId: number, notification: string, ttl: number): Promise<void> {
    const keys = vapid();
    if (keys?.subject == null) throw new Error("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set");
    const subscription = (await PushSubscription.signedBy(keys.publicKey).findBy({ id: subscriptionId })) as PushSubscription | null;
    if (subscription === null) return;
    try {
      await WebPush.payloadSend({
        message: notification,
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        vapid: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        ttl,
        urgency: "high",
        openTimeout: TIMEOUT,
        readTimeout: TIMEOUT,
      });
    } catch (error) {
      if (!(error instanceof ExpiredSubscription || error instanceof InvalidSubscription)) throw error;
      await subscription.destroy();
    }
  }
}
