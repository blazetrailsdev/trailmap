import { describe, expect, it } from "vitest";
import { keyBytes, subscriptionParams, unsupported } from "../../app/assets/javascripts/push-test.js";

describe("keyBytes", () => {
  it("decodes a base64url VAPID key, padded as web-push writes it or not", () => {
    const key = "BPl-_w==";
    expect([...keyBytes(key)]).toEqual([4, 249, 126, 255]);
    expect([...keyBytes("BPl-_w")]).toEqual([4, 249, 126, 255]);
  });
});

describe("subscriptionParams", () => {
  it("flattens a PushSubscription to what POST /push-test takes", () => {
    const subscription = { toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", expirationTime: null, keys: { p256dh: "P", auth: "A" } }) };
    expect(subscriptionParams(subscription)).toEqual({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "P", auth: "A" });
  });
});

describe("unsupported", () => {
  const capable = { isSecureContext: true, navigator: { serviceWorker: {} }, PushManager: class {}, Notification: class {} };

  it("is null in a browser that can do web push", () => {
    expect(unsupported(capable)).toBeNull();
  });

  it("names what is missing", () => {
    expect(unsupported({ ...capable, isSecureContext: false })).toContain("https");
    expect(unsupported({ ...capable, navigator: {} })).toContain("service workers");
    const { PushManager: _push, ...noPush } = capable;
    expect(unsupported(noPush)).toContain("Push API");
    const { Notification: _notification, ...noNotification } = capable;
    expect(unsupported(noNotification)).toContain("notifications");
  });
});
