/**
 * Web push: the application server's VAPID identity, and which push services
 * it will post to.
 *
 * The key pair comes from `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, read
 * once into `config.x.webPush` (config/application.ts); this is their only
 * reader. `scripts/vapid-keys.sh` makes a pair. A browser's subscription is
 * bound to the public key it subscribed with, so a deployment keeps its pair,
 * and two deployments (production, a preview) never share one.
 */
import { Trails } from "@blazetrails/trailties";

/** What `WebPush.payloadSend` signs its request with. */
export interface Vapid {
  publicKey: string;
  privateKey: string;
  subject: string | null;
}

/** The VAPID identity, or null when either key is unset or blank. */
export function vapid(): Vapid | null {
  const x = Trails.application!.config.x.webPush;
  const [publicKey, privateKey, subject] = [x.publicKey, x.privateKey, x.subject].map((value) =>
    typeof value === "string" ? value.trim() : "",
  );
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: subject || null };
}

/**
 * The push services a subscription's endpoint may name: Chrome and every
 * Chromium browser (FCM), Firefox, Safari and Edge.
 *
 * The endpoint arrives from the browser and the server POSTs to it, so without
 * this list the page would post to any URL its visitor typed. A leading dot
 * matches any subdomain.
 */
export const PUSH_HOSTS: readonly string[] = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
];

/** Why `endpoint` cannot be pushed to, or null when it can. */
export function pushEndpointProblem(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "The subscription's endpoint is not a URL.";
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") {
    return "The subscription's endpoint is not a plain https URL.";
  }
  const known = PUSH_HOSTS.some((host) => (host.startsWith(".") ? url.hostname.endsWith(host) : url.hostname === host));
  return known ? null : `${url.hostname} is not a push service trailmap knows.`;
}
