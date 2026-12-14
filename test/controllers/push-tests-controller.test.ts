import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";
import { ExpiredSubscription, InvalidSubscription, WebPush } from "@blazetrails/web-push";
import { PushTestsController } from "../../app/controllers/push-tests-controller.ts";
import { setX } from "../support/config-x.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

const SUBSCRIPTION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj4",
  auth: "kchDq80fpFl7OSEmUAM1vA",
};

async function request(
  method: "get" | "post",
  action: string,
  params: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  const tc = await controllerTestCase(PushTestsController);
  await tc[method](action, { params });
  return { status: tc.response.status, body: String(tc.response.body) };
}

describe("PushTestsController", () => {
  const payloadSend = vi.spyOn(WebPush, "payloadSend");
  const pause = vi.spyOn(PushTestsController, "pause");

  beforeEach(() => {
    payloadSend.mockReset();
    payloadSend.mockResolvedValue(undefined as never);
    pause.mockReset();
    pause.mockResolvedValue();
    setX("webPush", "publicKey", "PUBLICKEY-PUBLICKEY");
    setX("webPush", "privateKey", "PRIVATEKEY");
  });

  afterEach(() => {
    for (const key of ["publicKey", "privateKey", "subject"]) setX("webPush", key, undefined);
    setX("preview", "pr", undefined);
  });

  it("warns that Unsubscribe also ends release notifications", async () => {
    expect((await request("get", "show")).body).toContain("Unsubscribe also turns off its\n“Notify me”");
  });

  it("renders the buttons, the public key for the script, and never the private key", async () => {
    const { status, body } = await request("get", "show");
    expect(status).toBe(200);
    expect(body).toContain('data-public-key="PUBLICKEY-PUBLICKEY"');
    expect(body).toContain('data-deliver-path="/push-test"');
    for (const id of ["pushTestSubscribe", "pushTestUnsubscribe", "pushTestLocal", "pushTestSend", "pushTestSendLater", "pushTestReceived"]) {
      expect(body).toContain(`id="${id}"`);
    }
    expect(body).toMatch(/src="[^"]*push-test[^"]*\.js"/);
    expect(body).not.toContain("PRIVATEKEY");
  });

  it("says so when the VAPID keys are not set", async () => {
    setX("webPush", "privateKey", undefined);
    const { body } = await request("get", "show");
    expect(body).toContain('data-public-key=""');
    expect(body).toContain("<code>VAPID_PRIVATE_KEY</code> are not set");
  });

  it("pushes one notification to the posted subscription, signed with the VAPID pair", async () => {
    setX("webPush", "subject", "mailto:ops@example.com");
    const { status, body } = await request("post", "deliver", SUBSCRIPTION);
    expect(status).toBe(200);
    expect(JSON.parse(body)).toEqual({ ok: true, message: "fcm.googleapis.com accepted the push. The notification should appear within a few seconds." });
    expect(payloadSend).toHaveBeenCalledTimes(1);
    const sent = payloadSend.mock.calls[0]![0];
    expect(sent).toMatchObject({
      ...SUBSCRIPTION,
      vapid: { subject: "mailto:ops@example.com", publicKey: "PUBLICKEY-PUBLICKEY", privateKey: "PRIVATEKEY" },
      ttl: 60,
      urgency: "high",
      openTimeout: 5,
      readTimeout: 5,
    });
    const message = JSON.parse(sent.message!);
    expect(message.title).toBe("trailmap");
    expect(message.body).toMatch(/^A test notification, sent \d\d:\d\d:\d\d UTC\.$/);
    expect(message.url).toBe("/push-test");
  });

  it("signs as the site itself, as https, when no subject is set, and names the preview in the title", async () => {
    setX("preview", "pr", "160");
    await request("post", "deliver", SUBSCRIPTION);
    const sent = payloadSend.mock.calls[0]![0];
    expect(sent.vapid!.subject).toBe("https://test.host");
    expect(JSON.parse(sent.message!).title).toBe("trailmap#160 preview");
  });

  it("refuses without VAPID keys, before anything is sent", async () => {
    setX("webPush", "publicKey", undefined);
    const { status, body } = await request("post", "deliver", SUBSCRIPTION);
    expect(status).toBe(503);
    expect(JSON.parse(body)).toEqual({ ok: false, message: "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set, so nothing can be pushed." });
    expect(payloadSend).not.toHaveBeenCalled();
  });

  it("refuses an incomplete subscription", async () => {
    const { status, body } = await request("post", "deliver", { ...SUBSCRIPTION, auth: " " });
    expect(status).toBe(422);
    expect(JSON.parse(body).message).toBe("Give a subscription: endpoint, p256dh and auth.");
    expect(payloadSend).not.toHaveBeenCalled();
  });

  it("refuses an endpoint that is not a push service, so the page cannot be aimed at another host", async () => {
    const { status, body } = await request("post", "deliver", { ...SUBSCRIPTION, endpoint: "https://btwhooks.web/control" });
    expect(status).toBe(422);
    expect(JSON.parse(body).message).toBe("btwhooks.web is not a push service trailmap knows.");
    expect(payloadSend).not.toHaveBeenCalled();
  });

  it("refuses a key that cannot be encrypted to, as the subscription's fault and before anything is sent", async () => {
    const offCurve = await request("post", "deliver", { ...SUBSCRIPTION, p256dh: "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj8" });
    expect(offCurve.status).toBe(422);
    expect(JSON.parse(offCurve.body)).toEqual({ ok: false, message: "The subscription's p256dh is not a P-256 public key." });
    const shortAuth = await request("post", "deliver", { ...SUBSCRIPTION, auth: "AUTH" });
    expect(shortAuth.status).toBe(422);
    expect(JSON.parse(shortAuth.body).message).toBe("The subscription's auth is not a 16-byte secret.");
    expect(payloadSend).not.toHaveBeenCalled();
  });

  it("sends padded keys unpadded", async () => {
    await request("post", "deliver", { ...SUBSCRIPTION, p256dh: `${SUBSCRIPTION.p256dh}=`, auth: `${SUBSCRIPTION.auth}==` });
    expect(payloadSend.mock.calls[0]![0]).toMatchObject({ p256dh: SUBSCRIPTION.p256dh, auth: SUBSCRIPTION.auth });
  });

  it("refuses an endpoint a URL parser would repair, so both apps refuse the same ones", async () => {
    const { status, body } = await request("post", "deliver", { ...SUBSCRIPTION, endpoint: "https://fcm.googleapis.com/fcm/send/a b" });
    expect(status).toBe(422);
    expect(JSON.parse(body).message).toBe("The subscription's endpoint is not a plain https URL.");
    expect(payloadSend).not.toHaveBeenCalled();
  });

  it("waits a delay out on the server, then pushes", async () => {
    const order: string[] = [];
    pause.mockImplementation(async () => void order.push("pause"));
    payloadSend.mockImplementation((async () => void order.push("send")) as never);
    const { status } = await request("post", "deliver", { ...SUBSCRIPTION, delay: "5" });
    expect(status).toBe(200);
    expect(pause.mock.calls).toEqual([[5]]);
    expect(order).toEqual(["pause", "send"]);
  });

  it("takes a delay of 10, the most allowed, and one with spaces around it", async () => {
    for (const delay of ["10", " 5 "]) {
      const { status } = await request("post", "deliver", { ...SUBSCRIPTION, delay });
      expect(status, delay).toBe(200);
    }
    expect(pause.mock.calls).toEqual([[10], [5]]);
    expect(payloadSend).toHaveBeenCalledTimes(2);
  });

  it("does not wait when no delay, or none at all, is asked for", async () => {
    await request("post", "deliver", SUBSCRIPTION);
    await request("post", "deliver", { ...SUBSCRIPTION, delay: "0" });
    expect(pause).not.toHaveBeenCalled();
    expect(payloadSend).toHaveBeenCalledTimes(2);
  });

  it("refuses a delay that is not a whole number of seconds, 10 at most", async () => {
    for (const delay of ["11", "99", "100", "-1", "1.5", "5s", "five"]) {
      const { status, body } = await request("post", "deliver", { ...SUBSCRIPTION, delay });
      expect(status, delay).toBe(422);
      expect(JSON.parse(body).message, delay).toBe("delay is a whole number of seconds, 10 at most.");
    }
    expect(pause).not.toHaveBeenCalled();
    expect(payloadSend).not.toHaveBeenCalled();
  });

  it("answers 410 when the push service says the subscription is gone", async () => {
    payloadSend.mockRejectedValue(new ExpiredSubscription({ body: "" } as never, "fcm.googleapis.com"));
    const { status, body } = await request("post", "deliver", SUBSCRIPTION);
    expect(status).toBe(410);
    expect(JSON.parse(body)).toEqual({ ok: false, message: "fcm.googleapis.com says this subscription is gone. Unsubscribe, then enable notifications again." });
  });

  it("answers 410 as well when the push service does not know the subscription (404)", async () => {
    payloadSend.mockRejectedValue(new InvalidSubscription({ body: "" } as never, "fcm.googleapis.com"));
    const { status, body } = await request("post", "deliver", SUBSCRIPTION);
    expect(status).toBe(410);
    expect(JSON.parse(body).message).toBe("fcm.googleapis.com says this subscription is gone. Unsubscribe, then enable notifications again.");
  });

  it("answers 502 with the first line of any other failure", async () => {
    payloadSend.mockRejectedValue(new Error("host: fcm.googleapis.com, #<Net::HTTPForbidden 403 Forbidden readbody=true>\nbody:\nnope"));
    const { status, body } = await request("post", "deliver", SUBSCRIPTION);
    expect(status).toBe(502);
    expect(JSON.parse(body).message).toBe("The push to fcm.googleapis.com failed: host: fcm.googleapis.com, #<Net::HTTPForbidden 403 Forbidden readbody=true>");
  });
});

describe("the service worker", () => {
  it("is one file, served from the root by both apps", async () => {
    const [ours, rails] = await Promise.all(["public/service-worker.js", "rails/public/service-worker.js"].map((path) => getFs().readFile(path, "utf8")));
    expect(String(ours)).toContain('addEventListener("push"');
    expect(String(rails)).toBe(String(ours));
  });
});
