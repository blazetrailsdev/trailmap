import type { Relation } from "@blazetrails/activerecord";
import { Hub } from "./hub.ts";

/** A browser's push subscription, as `pushKeysProblem` and `pushEndpointProblem` passed it. */
export interface SubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * A browser that asked `/releases` to notify it.
 *
 * `public_key` is the VAPID key it subscribed with. A push service refuses a
 * push signed with any other, and the hub is read by more than one signer (the
 * Rails twin, a preview's clone), so every read goes through `signedBy`.
 */
export class PushSubscription extends Hub {
  declare endpoint: string;
  declare p256dh: string;
  declare auth: string;
  declare public_key: string;

  /** The subscriptions `publicKey`'s owner can push to. */
  static signedBy(publicKey: string): Relation<PushSubscription> {
    return this.where({ public_key: publicKey }) as Relation<PushSubscription>;
  }

  /** The `signedBy` one whose endpoint has this SHA-256, in hex: an endpoint is a secret, and a digest can go in a URL. */
  static withDigest(publicKey: string, digest: string): Relation<PushSubscription> {
    return this.signedBy(publicKey).where("encode(sha256(convert_to(endpoint, 'UTF8')), 'hex') = ?", digest) as Relation<PushSubscription>;
  }

  /** Store a subscription, or its new keys when the endpoint is already stored. */
  static async subscribe(keys: SubscriptionKeys, publicKey: string): Promise<void> {
    await this.upsert({ ...keys, public_key: publicKey }, { uniqueBy: "endpoint" });
  }
}
