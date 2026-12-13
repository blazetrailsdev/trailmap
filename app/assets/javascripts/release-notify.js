// "Notify me" on /releases: subscribe this browser to the pushes a release
// sends when it needs its operator, and unsubscribe it
// (ReleaseSubscriptionsController). The button says what pressing it does.
import { keyBytes, subscriptionParams, unsupported } from "./push-test.js";

/** An endpoint's SHA-256 in hex, what `GET /releases/subscription` asks by. */
export async function endpointDigest(endpoint) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Wire `button` (`data-public-key`, `data-path`), reporting to `status`. Resolves once its first state is drawn. */
export async function wireNotify(button, status, scope = window) {
  const { publicKey, path } = button.dataset;
  if (!publicKey) return;
  const problem = unsupported(scope);
  if (problem) {
    button.title = problem;
    return;
  }
  let subscribed = false;

  function say(text, failed = false) {
    status.textContent = text;
    status.hidden = text === "";
    status.classList.toggle("deploy-err", failed);
  }

  async function ask(method, body) {
    const meta = document.querySelector('meta[name="csrf-token"]');
    const response = await scope.fetch(path, {
      method,
      headers: { "Content-Type": "application/json", Accept: "application/json", ...(meta ? { "X-CSRF-Token": meta.content } : {}) },
      body: JSON.stringify(body),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.message || "HTTP " + response.status);
    return answer.message;
  }

  const current = async () => (await scope.navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription() ?? null;

  async function subscribe() {
    if ((await scope.Notification.requestPermission()) !== "granted") throw new Error("Permission to notify was not granted.");
    await scope.navigator.serviceWorker.register("/service-worker.js");
    const worker = await scope.navigator.serviceWorker.ready;
    // One the server does not know may be bound to an older VAPID key, and the
    // browser refuses a second key until it is gone.
    await (await worker.pushManager.getSubscription())?.unsubscribe();
    const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    const message = await ask("POST", subscriptionParams(subscription));
    subscribed = true;
    return message;
  }

  async function unsubscribe() {
    const subscription = await current();
    const message = subscription ? await ask("DELETE", { endpoint: subscription.endpoint }) : "";
    await subscription?.unsubscribe();
    subscribed = false;
    return message;
  }

  // One action at a time, and whatever it throws is said beside the button.
  async function run(action) {
    button.disabled = true;
    try {
      say((await action()) ?? "");
    } catch (error) {
      say(String(error?.message || error), true);
    }
    button.textContent = subscribed ? "Stop notifying me" : "Notify me";
    button.disabled = false;
  }

  button.addEventListener("click", () => run(subscribed ? unsubscribe : subscribe));
  await run(async () => {
    const subscription = await current();
    if (!subscription) return;
    const response = await scope.fetch(`${path}?digest=${await endpointDigest(subscription.endpoint)}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Whether this browser is notified could not be read: HTTP " + response.status);
    subscribed = (await response.json()).subscribed === true;
  });
}
