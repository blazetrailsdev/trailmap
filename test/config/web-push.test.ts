import { afterEach, describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { pushEndpointHost, pushEndpointProblem, pushKey, pushKeysProblem, vapid } from "../../config/web-push.ts";

afterEach(() => {
  for (const key of ["publicKey", "privateKey", "subject"]) setX("webPush", key, undefined);
});

describe("vapid", () => {
  it("is null until both keys are set", () => {
    expect(vapid()).toBeNull();
    setX("webPush", "publicKey", "PUBLIC");
    expect(vapid()).toBeNull();
    setX("webPush", "privateKey", "  ");
    expect(vapid()).toBeNull();
  });

  it("reads the pair, trimmed, and a blank subject as none", () => {
    setX("webPush", "publicKey", " PUBLIC\n");
    setX("webPush", "privateKey", "PRIVATE");
    setX("webPush", "subject", " ");
    expect(vapid()).toEqual({ publicKey: "PUBLIC", privateKey: "PRIVATE", subject: null });
    setX("webPush", "subject", "mailto:ops@example.com");
    expect(vapid()!.subject).toBe("mailto:ops@example.com");
  });
});

describe("pushEndpointProblem", () => {
  it("passes the push services browsers subscribe with", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-by3p.notify.windows.com/w/?token=abc",
    ]) {
      expect(pushEndpointProblem(endpoint)).toBeNull();
    }
  });

  // The same list is in rails/test/lib/push_config_test.rb: these are the
  // strings WHATWG URL and Ruby's URI read differently, and both apps must
  // refuse every one.
  it("refuses anything that is not a plain https URL, whatever a URL parser would make of it", () => {
    for (const endpoint of [
      "not a url",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/x",
      "https://fcm.googleapis.com:443/x",
      "https://user@fcm.googleapis.com/x",
      "https://fcm.googleapis.com",
      "https://fcm.googleapis.com/fcm/send/a b",
      "https://fcm.googleapis.com/fcm/send/a|b",
      "https://fcm.googleapis.com/fcm/send/a%zz",
      "https://fcm.googleapis.com/fcm/send/a#b",
      "https://fcm.googleapis.com/fcm/send/a\nb",
      "https://FCM.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com./fcm/send/abc",
      "https://.push.apple.com/abc",
      "https://wéb.push.apple.com/abc",
    ]) {
      expect(pushEndpointProblem(endpoint), endpoint).toBe("The subscription's endpoint is not a plain https URL.");
      expect(pushEndpointHost(endpoint), endpoint).toBeNull();
    }
  });

  it("names the host of a plain https endpoint", () => {
    expect(pushEndpointHost("https://web.push.apple.com/a%20b?c=d")).toBe("web.push.apple.com");
  });

  it("refuses a host that is not a push service, including one that only ends like one", () => {
    expect(pushEndpointProblem("https://btwhooks.web/control")).toBe("btwhooks.web is not a push service trailmap knows.");
    expect(pushEndpointProblem("https://evilfcm.googleapis.com.example.com/x")).toContain("is not a push service");
    expect(pushEndpointProblem("https://evilpush.apple.com/x")).toContain("is not a push service");
    expect(pushEndpointProblem("https://notfcm.googleapis.com/x")).toContain("is not a push service");
  });
});

describe("pushKeysProblem", () => {
  const P256DH = "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj4";
  const AUTH = "kchDq80fpFl7OSEmUAM1vA";

  it("passes a P-256 public key and a 16-byte secret, padded or not", () => {
    expect(pushKeysProblem(P256DH, AUTH)).toBeNull();
    expect(pushKeysProblem(`${P256DH}=`, `${AUTH}==`)).toBeNull();
  });

  // The same list is in rails/test/lib/push_config_test.rb.
  it("refuses a p256dh that is not a point on the curve", () => {
    for (const p256dh of ["P256DH", "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj8", P256DH.slice(1), `${P256DH}A`, `${P256DH}==`, P256DH.replace("7", "/"), `A${P256DH.slice(1)}`]) {
      expect(pushKeysProblem(p256dh, AUTH), p256dh).toBe("The subscription's p256dh is not a P-256 public key.");
    }
  });

  it("refuses an auth that is not 16 bytes of base64url", () => {
    for (const auth of ["AUTH", AUTH.slice(1), `${AUTH}A`, `${AUTH}=`, AUTH.replace("7", "+")]) {
      expect(pushKeysProblem(P256DH, auth), auth).toBe("The subscription's auth is not a 16-byte secret.");
    }
  });

  it("respells a key as unpadded base64url with no stray bits", () => {
    expect(pushKey(`${P256DH}=`, 87)).toBe(P256DH);
    expect(pushKey(`${AUTH}==`, 22)).toBe(AUTH);
    expect(pushKey(`${AUTH.slice(0, 21)}B`, 22)).toBe(AUTH);
  });
});
