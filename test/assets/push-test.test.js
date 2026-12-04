import { describe, expect, it } from "vitest";
import { keyBytes, receivedText, subscriptionParams, unsupported } from "../../app/assets/javascripts/push-test.js";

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

describe("receivedText", () => {
  const at = new Date(2026, 11, 4, 9, 5, 7);

  it("says the push arrived, and where to look when nothing was shown", () => {
    const text = receivedText({ body: "A test notification, sent 14:05:06 UTC.", failure: null }, at);
    expect(text).toContain('"A test notification, sent 14:05:06 UTC." arrived at 09:05:07 and the browser took the notification.');
    expect(text).toContain("operating system");
  });

  it("says why the browser refused to show it", () => {
    expect(receivedText({ body: "B", failure: "No notification permission" }, at)).toBe('"B" arrived at 09:05:07, but the browser refused to show it: No notification permission');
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
