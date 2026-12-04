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
import { createECDH } from "node:crypto";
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

/**
 * A plain https URL, as a pattern and not a parser's opinion: lower-case
 * ASCII host, no port, no userinfo, no fragment, and a path of RFC 3986
 * characters. WHATWG `URL` and Ruby's `URI` disagree about what a URL is (a
 * space or `|` in the path, a Unicode host), and the Rails twin must refuse
 * exactly what this refuses, so both match these characters and neither asks
 * its parser. Every endpoint a browser hands out fits.
 */
const ENDPOINT = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)\/(?:[A-Za-z0-9._~!$&'()*+,;=:@/?-]|%[0-9A-Fa-f]{2})*$/;

/** The host of a plain https `endpoint`, or null when it is not one. */
export function pushEndpointHost(endpoint: string): string | null {
  return ENDPOINT.exec(endpoint)?.[1] ?? null;
}

/** Why `endpoint` cannot be pushed to, or null when it can. */
export function pushEndpointProblem(endpoint: string): string | null {
  const host = pushEndpointHost(endpoint);
  if (host === null) return "The subscription's endpoint is not a plain https URL.";
  const known = PUSH_HOSTS.some((name) => (name.startsWith(".") ? host.endsWith(name) : host === name));
  return known ? null : `${host} is not a push service trailmap knows.`;
}

/** base64url of exactly `chars` characters, with or without its padding. */
function keyBytes(value: string, chars: number): Buffer | null {
  const body = value.slice(0, chars);
  const padded = body + "=".repeat((4 - (chars % 4)) % 4);
  if (body.length !== chars || (value !== body && value !== padded) || !/^[A-Za-z0-9_-]+$/.test(body)) return null;
  return Buffer.from(body, "base64url");
}

/** Whether `point` is an uncompressed point on P-256. */
function onCurve(point: Buffer): boolean {
  if (point.length !== 65 || point[0] !== 4) return false;
  try {
    const ours = createECDH("prime256v1");
    ours.generateKeys();
    ours.computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

/**
 * Why a subscription's keys cannot be encrypted to, or null when they can:
 * `p256dh` is the browser's P-256 public key (65 bytes) and `auth` its
 * 16-byte secret, both base64url.
 *
 * Checked here, before `WebPush.payloadSend`, because a bad key fails inside
 * its encryption with whatever OpenSSL or node says, and that is neither a
 * push service's failure (502) nor the same words in both apps.
 */
export function pushKeysProblem(p256dh: string, auth: string): string | null {
  const point = keyBytes(p256dh, 87);
  if (point === null || !onCurve(point)) return "The subscription's p256dh is not a P-256 public key.";
  if (keyBytes(auth, 22) === null) return "The subscription's auth is not a 16-byte secret.";
  return null;
}

/**
 * A key `pushKeysProblem` passed, as unpadded base64url with no stray bits:
 * the one spelling every decoder reads the same way.
 */
export function pushKey(value: string, chars: number): string {
  return keyBytes(value, chars)!.toString("base64url");
}
