import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ExpiredSubscription, InvalidSubscription, WebPush } from "@blazetrails/web-push";
import { ReleaseEventsController } from "../../app/controllers/release-events-controller.ts";
import { ReleaseSubscriptionsController } from "../../app/controllers/release-subscriptions-controller.ts";
import { ReleasePushJob } from "../../app/jobs/release-push-job.ts";
import { PushSubscription } from "../../app/models/push-subscription.ts";
import { setX } from "../support/config-x.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import { connectHubTestDatabase, HUB_SETUP_TIMEOUT, hasHubTestDatabase, releaseHubTestDatabase, truncateHub } from "../support/hub-schema.ts";

const SUBSCRIPTION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: "BC9XWLfBu3KRFXbvrlH7cIJWC4398dmh50kpcfiQxb5owHCaT6B0Rnrjk5jg3b3fQln76gYQxMNxjELOP7gycj4",
  auth: "kchDq80fpFl7OSEmUAM1vA",
};
/** `printf %s <endpoint> | sha256sum` */
const DIGEST = "4e9bdab8bbe7189c00aebb0922fc49fe40e00594c400f3e1b5dcf97a35c79f85";
const EVENT = { kind: "npm-auth", version: "0.1.0-alpha0.13", url: "https://www.npmjs.com/auth/cli/3b9e-77" };
const LOOPBACK = { Host: "127.0.0.1:8080" };

type Answer = { status: number; body: Record<string, unknown> };

async function subscription(method: "get" | "post" | "delete", params: Record<string, string>): Promise<Answer> {
  const tc = await controllerTestCase(ReleaseSubscriptionsController);
  await tc[method]({ get: "show", post: "create", delete: "destroy" }[method], { params });
  return { status: tc.response.status, body: JSON.parse(String(tc.response.body)) };
}

async function event(params: Record<string, string>, headers: Record<string, string> = LOOPBACK): Promise<Answer> {
  const tc = await controllerTestCase(ReleaseEventsController, headers);
  await tc.post("create", { params });
  return { status: tc.response.status, body: JSON.parse(String(tc.response.body)) };
}

beforeEach(() => {
  setX("webPush", "publicKey", "PUBLICKEY");
  setX("webPush", "privateKey", "PRIVATEKEY");
  setX("webPush", "subject", "mailto:ops@example.com");
});

afterEach(() => {
  for (const key of ["publicKey", "privateKey", "subject"]) setX("webPush", key, undefined);
});

describe("POST /releases/events, before it reads a subscription", () => {
  it("refuses anything but loopback, a browser's write included", async () => {
    for (const headers of [{ Host: "trailmap.example.com" }, { ...LOOPBACK, "X-Forwarded-For": "203.0.113.7" }, { ...LOOPBACK, Origin: "null" }]) {
      expect(await event(EVENT, headers)).toEqual({ status: 404, body: { error: "not_found" } });
    }
  });

  it("refuses an unknown kind, a version that is not one, and a url that is not https", async () => {
    expect(await event({ ...EVENT, kind: "published" })).toEqual({ status: 422, body: { error: "kind must be one of npm-auth, ready-to-merge" } });
    expect(await event({ ...EVENT, version: "latest" })).toEqual({ status: 422, body: { error: "version must be a release version" } });
    for (const url of ["", "javascript:alert(1)", "http://www.npmjs.com/x", "https:///x", "https://a.com/ ", "https://a.com/\u00a0", "https://a.com/\u00e9", "https://a.com/\n"]) {
      expect(await event({ ...EVENT, url })).toEqual({ status: 422, body: { error: "url must be an https URL" } });
    }
  });

  it("says so when the server cannot sign a push", async () => {
    setX("webPush", "subject", undefined);
    expect((await event(EVENT)).status).toBe(503);
    expect((await subscription("post", SUBSCRIPTION)).status).toBe(503);
  });
});

describe.skipIf(!hasHubTestDatabase())("release pushes", () => {
  const payloadSend = vi.spyOn(WebPush, "payloadSend");
  const was = ReleasePushJob.queueAdapter;
  let enqueued: Array<Record<string, unknown>>;

  beforeAll(connectHubTestDatabase, HUB_SETUP_TIMEOUT);
  afterAll(releaseHubTestDatabase);
  beforeEach(async () => {
    await truncateHub();
    payloadSend.mockReset();
    payloadSend.mockResolvedValue(undefined as never);
    ReleasePushJob.queueAdapter = "test";
    enqueued = (ReleasePushJob.queueAdapter as unknown as { enqueuedJobs: typeof enqueued }).enqueuedJobs;
    enqueued.length = 0;
  });
  afterEach(() => {
    ReleasePushJob.queueAdapter = was;
  });

  const stored = async (): Promise<PushSubscription> => {
    await PushSubscription.subscribe(SUBSCRIPTION, "PUBLICKEY");
    return (await PushSubscription.findBy({ endpoint: SUBSCRIPTION.endpoint })) as PushSubscription;
  };
  const perform = (id: unknown): Promise<unknown> => (new ReleasePushJob(id, "{}", 600) as unknown as { performNow(): Promise<unknown> }).performNow();

  it("stores a subscription once, says it is stored, and forgets it", async () => {
    expect((await subscription("get", { digest: DIGEST })).body).toEqual({ subscribed: false });
    expect((await subscription("post", { ...SUBSCRIPTION, auth: `${SUBSCRIPTION.auth}==` })).body.ok).toBe(true);
    expect((await subscription("post", SUBSCRIPTION)).status).toBe(200);

    const rows = await PushSubscription.all().toArray();
    expect(rows.map((row) => [row.endpoint, row.p256dh, row.auth, row.public_key])).toEqual([
      [SUBSCRIPTION.endpoint, SUBSCRIPTION.p256dh, SUBSCRIPTION.auth, "PUBLICKEY"],
    ]);
    expect((await subscription("get", { digest: DIGEST })).body).toEqual({ subscribed: true });

    expect((await subscription("delete", { endpoint: SUBSCRIPTION.endpoint })).body.ok).toBe(true);
    expect(await PushSubscription.count()).toBe(0);
  });

  it("does not count a subscription made with another VAPID key", async () => {
    await PushSubscription.subscribe(SUBSCRIPTION, "OLDKEY");
    expect((await subscription("get", { digest: DIGEST })).body).toEqual({ subscribed: false });
    expect(await event(EVENT)).toEqual({ status: 202, body: { queued: 0 } });
  });

  it("finds a subscription by its signer and its endpoint's digest", async () => {
    const { id } = await stored();
    await PushSubscription.subscribe({ ...SUBSCRIPTION, endpoint: `${SUBSCRIPTION.endpoint}2` }, "OLDKEY");
    expect((await PushSubscription.signedBy("PUBLICKEY").toArray()).map((row) => row.id)).toEqual([id]);
    expect((await PushSubscription.withDigest("PUBLICKEY", DIGEST).toArray()).map((row) => row.id)).toEqual([id]);
    expect(await PushSubscription.withDigest("OLDKEY", DIGEST).count()).toBe(0);
  });

  it("refuses an endpoint that is not a push service", async () => {
    const { status, body } = await subscription("post", { ...SUBSCRIPTION, endpoint: "https://btwhooks.web/control" });
    expect([status, body.message]).toEqual([422, "btwhooks.web is not a push service trailmap knows."]);
    expect(await PushSubscription.count()).toBe(0);
  });

  it("queues one push per subscription, opening the event's url", async () => {
    const { id } = await stored();
    await PushSubscription.subscribe({ ...SUBSCRIPTION, endpoint: `${SUBSCRIPTION.endpoint}2` }, "PUBLICKEY");
    expect(await event(EVENT)).toEqual({ status: 202, body: { queued: 2 } });
    expect(enqueued).toHaveLength(2);
    const [subscriptionId, notification, ttl] = enqueued[0].arguments as [number, string, number];
    expect([subscriptionId, ttl]).toEqual([id, 600]);
    expect(JSON.parse(notification)).toEqual({
      title: "Approve npm publish",
      body: "v0.1.0-alpha0.13 is waiting for you on npm. The link expires in minutes.",
      url: EVENT.url,
    });

    await event({ ...EVENT, kind: "ready-to-merge", url: "https://github.com/blazetrailsdev/trails/pull/1" });
    expect(JSON.parse((enqueued[2].arguments as string[])[1]).title).toBe("Ready to merge");
  });

  it("pushes the notification, signed with the VAPID pair", async () => {
    await perform((await stored()).id);
    expect(payloadSend).toHaveBeenCalledWith(
      expect.objectContaining({
        ...SUBSCRIPTION,
        message: "{}",
        ttl: 600,
        urgency: "high",
        vapid: { subject: "mailto:ops@example.com", publicKey: "PUBLICKEY", privateKey: "PRIVATEKEY" },
      }),
    );
    expect(await PushSubscription.count()).toBe(1);
  });

  it("deletes a subscription the push service says is gone, and skips one already deleted", async () => {
    for (const gone of [ExpiredSubscription, InvalidSubscription]) {
      payloadSend.mockRejectedValueOnce(Object.create(gone.prototype) as Error);
      const { id } = await stored();
      await perform(id);
      expect(await PushSubscription.count()).toBe(0);
      await perform(id);
    }
    expect(payloadSend).toHaveBeenCalledTimes(2);
  });

  it("skips a subscription made with another VAPID key than it would sign with", async () => {
    const { id } = await stored();
    setX("webPush", "publicKey", "NEWKEY");
    await perform(id);
    expect(payloadSend).not.toHaveBeenCalled();
    expect(await PushSubscription.count()).toBe(1);
  });

  it("keeps the subscription and retries on any other failure", async () => {
    payloadSend.mockRejectedValueOnce(new Error("connection refused"));
    await perform((await stored()).id);
    expect(await PushSubscription.count()).toBe(1);
    expect(enqueued).toHaveLength(1);
  });
});
