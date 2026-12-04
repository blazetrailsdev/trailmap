// The /push-test page: subscribe this browser to web push, and ask the server
// to push to it (PushTestsController). The subscription lives in the browser's
// push manager and nowhere else; every send posts it to the server again.
import { pageLife } from "./page-life.js";

/** A base64url string as bytes, which is what every browser takes as an applicationServerKey. */
export function keyBytes(base64url) {
  const base64 = base64url.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** What POST /push-test takes, from a PushSubscription. */
export function subscriptionParams(subscription) {
  const { endpoint, keys = {} } = subscription.toJSON();
  return { endpoint, p256dh: keys.p256dh || "", auth: keys.auth || "" };
}

/** Why this browser cannot do web push here, or null when it can. */
export function unsupported(scope) {
  if (!scope.isSecureContext) return "web push needs https (or localhost)";
  if (!("serviceWorker" in scope.navigator)) return "this browser has no service workers";
  if (!("PushManager" in scope)) return "this browser has no Push API (on iOS, add the site to the Home Screen first)";
  if (!("Notification" in scope)) return "this browser has no notifications";
  return null;
}

/** What the page says about a push its service worker reported (public/service-worker.js). */
export function receivedText(message, at) {
  const time = at.toTimeString().slice(0, 8);
  const what = '"' + message.body + '" arrived at ' + time;
  if (message.failure) return what + ", but the browser refused to show it: " + message.failure;
  return what + " and the browser took the notification. If none appeared, the operating system is hiding it: check its notification settings for this browser, and Do Not Disturb.";
}

function start(root) {
  const life = pageLife();
  const byId = (id) => document.getElementById(id);
  const publicKey = root.dataset.publicKey;
  const buttons = {
    subscribe: byId("pushTestSubscribe"),
    unsubscribe: byId("pushTestUnsubscribe"),
    local: byId("pushTestLocal"),
    send: byId("pushTestSend"),
    sendLater: byId("pushTestSendLater"),
  };
  let subscription = null;
  let busy = false;

  function report(ok, message) {
    byId("pushTestOutcome").hidden = false;
    const badge = byId("pushTestOutcomeBadge");
    badge.className = "badge s-" + (ok ? "done" : "blocked");
    badge.textContent = ok ? "ok" : "error";
    byId("pushTestOutcomeMessage").textContent = message;
  }

  const problem = unsupported(window);
  function paint() {
    const permission = problem ? null : Notification.permission;
    byId("pushTestBrowser").textContent = problem || "notifications " + { default: "not asked yet", granted: "allowed", denied: "blocked in this browser's site settings" }[permission];
    byId("pushTestSubscription").textContent = subscription ? new URL(subscription.endpoint).hostname + ", …" + subscription.endpoint.slice(-8) : "none";
    const ready = !problem && !busy;
    buttons.subscribe.disabled = !ready || !publicKey || subscription !== null || permission === "denied";
    buttons.unsubscribe.disabled = !ready || subscription === null;
    buttons.local.disabled = !ready || permission !== "granted";
    buttons.send.disabled = buttons.sendLater.disabled = !ready || !publicKey || subscription === null;
  }

  // One action at a time, and whatever it throws is said on the page.
  async function run(action) {
    if (busy) return;
    busy = true;
    paint();
    try {
      await action();
    } catch (error) {
      report(false, error && error.message ? error.message : String(error));
    }
    busy = false;
    paint();
  }

  const registration = () => navigator.serviceWorker.register("/service-worker.js").then(() => navigator.serviceWorker.ready);

  async function subscribe() {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Permission to notify was not granted.");
    const worker = await registration();
    subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    report(true, "Subscribed with " + new URL(subscription.endpoint).hostname + ".");
  }

  async function unsubscribe() {
    await subscription.unsubscribe();
    subscription = null;
    report(true, "Unsubscribed.");
  }

  async function local() {
    const worker = await registration();
    await worker.showNotification("trailmap", { body: "A local notification: no push was involved.", icon: "/icon.png", data: { url: window.location.pathname } });
    report(true, "Asked the service worker to show a notification.");
  }

  // `delay` seconds are waited out by the server, so they pass whether or not
  // this page is still running; keepalive lets the request outlive it too.
  async function send(delay = 0) {
    const meta = document.querySelector('meta[name="csrf-token"]');
    const response = await life.fetch(root.dataset.deliverPath, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...(meta ? { "X-CSRF-Token": meta.content } : {}) },
      body: JSON.stringify({ ...subscriptionParams(subscription), ...(delay ? { delay: String(delay) } : {}) }),
      keepalive: true,
    });
    let answer;
    try {
      answer = await response.json();
    } catch {
      answer = { ok: false, message: "HTTP " + response.status };
    }
    report(response.ok && answer.ok === true, String(answer.message));
  }

  life.listen(buttons.subscribe, "click", () => run(subscribe));
  life.listen(buttons.unsubscribe, "click", () => run(unsubscribe));
  life.listen(buttons.local, "click", () => run(local));
  life.listen(buttons.send, "click", () => run(send));
  life.listen(buttons.sendLater, "click", () =>
    run(async () => {
      report(true, "The server pushes in 5 seconds. Switch tabs, leave the browser or lock the phone now.");
      await send(5);
    }),
  );

  paint();
  if (!problem) {
    life.listen(navigator.serviceWorker, "message", (event) => {
      if (event.data && event.data.type === "push-received") byId("pushTestReceived").textContent = receivedText(event.data, new Date());
    });
    // A subscription made on an earlier visit is still the browser's.
    run(async () => {
      const worker = await navigator.serviceWorker.getRegistration("/");
      subscription = worker ? await worker.pushManager.getSubscription() : null;
    });
  }
}

const root = typeof document === "undefined" ? null : document.getElementById("pushTest");
if (root) start(root);
