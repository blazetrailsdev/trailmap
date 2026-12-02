import { afterEach, describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { pushEndpointProblem, vapid } from "../../config/web-push.ts";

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

  it("refuses anything that is not a plain https URL", () => {
    expect(pushEndpointProblem("not a url")).toBe("The subscription's endpoint is not a URL.");
    for (const endpoint of ["http://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x"]) {
      expect(pushEndpointProblem(endpoint)).toBe("The subscription's endpoint is not a plain https URL.");
    }
  });

  it("refuses a host that is not a push service, including one that only ends like one", () => {
    expect(pushEndpointProblem("https://btwhooks.web/control")).toBe("btwhooks.web is not a push service trailmap knows.");
    expect(pushEndpointProblem("https://evilfcm.googleapis.com.example.com/x")).toContain("is not a push service");
    expect(pushEndpointProblem("https://evilpush.apple.com/x")).toContain("is not a push service");
    expect(pushEndpointProblem("https://notfcm.googleapis.com/x")).toContain("is not a push service");
  });
});
