// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { endpointDigest, wireNotify } from "../../app/assets/javascripts/release-notify.js";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc";

/** A browser whose push manager holds `held`, and a server that has stored its subscription or not. */
function browser({ held = false, stored = false, permission = "granted", postStatus = 200 } = {}) {
  const asked = [];
  let subscription = null;
  const make = () => ({
    endpoint: ENDPOINT,
    toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: "P", auth: "A" } }),
    unsubscribe: async () => void (subscription = null),
  });
  if (held) subscription = make();
  const worker = {
    pushManager: { getSubscription: async () => subscription, subscribe: vi.fn(async () => (subscription = make())) },
  };
  return {
    asked,
    worker,
    held: () => subscription !== null,
    isSecureContext: true,
    PushManager: class {},
    Notification: { requestPermission: async () => permission },
    navigator: { serviceWorker: { getRegistration: async () => worker, register: async () => worker, ready: Promise.resolve(worker) } },
    fetch: async (url, options = {}) => {
      asked.push([options.method ?? "GET", url, options.body && JSON.parse(options.body)]);
      if (!options.method) return new Response(JSON.stringify({ subscribed: stored }));
      const status = options.method === "POST" ? postStatus : 200;
      return new Response(JSON.stringify({ ok: status === 200, message: `${options.method} ${status}` }), { status });
    },
  };
}

describe("endpointDigest", () => {
  it("is the endpoint's SHA-256 in hex, as Postgres computes it", async () => {
    expect(await endpointDigest("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("wireNotify", () => {
  let button;
  let status;
  beforeEach(() => {
    document.body.innerHTML = '<button id="b" disabled data-public-key="BPl-_w" data-path="/releases/subscription">Notify me</button><p id="s" hidden></p>';
    button = document.getElementById("b");
    status = document.getElementById("s");
  });
  const press = async () => {
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  };

  it("subscribes the browser and stores the subscription, then undoes both", async () => {
    const scope = browser();
    await wireNotify(button, status, scope);
    expect([button.textContent, button.disabled, status.hidden]).toEqual(["Notify me", false, true]);

    await press();
    expect(scope.asked).toEqual([["POST", "/releases/subscription", { endpoint: ENDPOINT, p256dh: "P", auth: "A" }]]);
    expect([button.textContent, status.textContent, scope.held()]).toEqual(["Stop notifying me", "POST 200", true]);

    await press();
    expect(scope.asked[1]).toEqual(["DELETE", "/releases/subscription", { endpoint: ENDPOINT }]);
    expect([button.textContent, scope.held()]).toEqual(["Notify me", false]);
  });

  it("asks the server, by digest, whether the browser's subscription is stored", async () => {
    for (const stored of [true, false]) {
      const scope = browser({ held: true, stored });
      await wireNotify(button, status, scope);
      expect(scope.asked).toEqual([["GET", `/releases/subscription?digest=${await endpointDigest(ENDPOINT)}`, undefined]]);
      expect(button.textContent).toBe(stored ? "Stop notifying me" : "Notify me");
    }
  });

  it("says why it could not, and stays off", async () => {
    await wireNotify(button, status, browser({ permission: "denied" }));
    await press();
    expect([button.textContent, status.textContent, status.hidden]).toEqual(["Notify me", "Permission to notify was not granted.", false]);
  });

  it("stays off when the server refuses the subscription", async () => {
    await wireNotify(button, status, browser({ postStatus: 503 }));
    await press();
    expect([button.textContent, status.textContent]).toEqual(["Notify me", "POST 503"]);
  });

  it("leaves the button disabled without a server key, or in a browser that cannot", async () => {
    await wireNotify(button, status, { ...browser(), isSecureContext: false });
    expect([button.disabled, button.title]).toEqual([true, "web push needs https (or localhost)"]);
    button.dataset.publicKey = "";
    await wireNotify(button, status, browser());
    expect(button.disabled).toBe(true);
  });
});
