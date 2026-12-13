import { vapid } from "../../config/web-push.ts";
import { ReleasePushJob } from "../jobs/release-push-job.ts";
import { PushSubscription } from "../models/push-subscription.ts";
import { VERSION_RE } from "../models/release.ts";
import { ApiController } from "./api-controller.ts";

/** What a release asks of its operator: the notification, and how many seconds a push service keeps it for a browser that is away. */
const KINDS = new Map([
  // npm's approval link expires in minutes: a later delivery would open a dead page.
  ["npm-auth", { title: "Approve npm publish", body: (version: string) => `v${version} is waiting for you on npm. The link expires in minutes.`, ttl: 600 }],
  ["ready-to-merge", { title: "Ready to merge", body: (version: string) => `The release PR for v${version} is ready to merge.`, ttl: 86_400 }],
]);

/**
 * `POST /releases/events` — ringo's release runner says a release needs its
 * operator: `{ kind: "npm-auth" | "ready-to-merge", version, url }`. Every
 * browser subscribed on `/releases` is pushed a notification that opens `url`.
 *
 * Loopback only, like the rest of the API. The pushes are jobs, one per
 * subscription, so the answer is 202 `{ queued }` and a slow push service
 * holds nobody up.
 */
export class ReleaseEventsController extends ApiController {
  async create(): Promise<void> {
    const [kind, version, url] = ["kind", "version", "url"].map((name) => {
      const value = this.params.get(name);
      return typeof value === "string" ? value : "";
    });
    const event = KINDS.get(kind);
    if (event === undefined) return this._refuse(`kind must be one of ${[...KINDS.keys()].join(", ")}`, 422);
    if (!VERSION_RE.test(version)) return this._refuse("version must be a release version", 422);
    // ASCII by name: `\s` is Unicode in JavaScript and not in Ruby, and the twin must refuse the same urls.
    if (!/^https:\/\/[!-.0-~]+\/[!-~]*$/.test(url)) return this._refuse("url must be an https URL", 422);
    const keys = vapid();
    if (keys?.subject == null) return this._refuse("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set", 503);

    const notification = JSON.stringify({ title: event.title, body: event.body(version), url });
    const subscriptions = await PushSubscription.signedBy(keys.publicKey).toArray();
    for (const subscription of subscriptions) await ReleasePushJob.performLater(subscription.id, notification, event.ttl);
    await this.render({ json: { queued: subscriptions.length }, status: 202 });
  }

  private async _refuse(error: string, status: number): Promise<void> {
    await this.render({ json: { error }, status });
  }
}
