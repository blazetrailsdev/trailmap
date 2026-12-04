// trailmap's service worker: it shows the notifications the server pushes
// (PushTestsController), tells the open pages that one arrived, and opens the
// page a clicked one names. It handles no
// fetch, so it never stands between a page and the network.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data.text() };
  }
  const title = data.title || "trailmap";
  const body = data.body || "";
  // Every open page is told the push arrived and whether the browser took the
  // notification, so /push-test can tell "the push never came" from "it came
  // and the operating system did not show it".
  const tell = (failure) =>
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windows) => windows.forEach((client) => client.postMessage({ type: "push-received", title, body, failure })));
  event.waitUntil(
    self.registration
      .showNotification(title, { body, icon: "/icon.png", data: { url: data.url || "/" } })
      .then(
        () => tell(null),
        // The pages are told, and the rejection still reaches waitUntil: the
        // browser has to see that this push showed nothing.
        (error) =>
          tell(String((error && error.message) || error)).then(() => {
            throw error;
          }),
      ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => client.url === url);
      return open ? open.focus() : self.clients.openWindow(url);
    }),
  );
});
