// What a page script owns while its page is shown: timers, listeners on
// document or window, sockets. Turbo Drive swaps <body> without unloading the
// document, so each of these would outlive the page that started it.
// `turbo:before-render` ends every life started so far, before the next body
// (whose script runs again, see application.js) starts its own.
//
// A dead life starts nothing: a socket's close or a timer that fires during
// teardown cannot reconnect or reschedule into the next page.
const live = new Set();

export function pageLife() {
  const cleanups = [];
  let alive = true;
  const own = (cleanup) => {
    if (alive) cleanups.push(cleanup);
    else cleanup();
  };
  const pending = new Promise(() => {});
  const quiet = (promise) =>
    promise.then(
      (value) => (alive ? value : pending),
      (error) => (alive ? Promise.reject(error) : pending),
    );
  const life = {
    get alive() {
      return alive;
    },
    every(fn, ms) {
      if (!alive) return undefined;
      const id = setInterval(fn, ms);
      own(() => clearInterval(id));
      return id;
    },
    later(fn, ms) {
      if (!alive) return undefined;
      const id = setTimeout(fn, ms);
      own(() => clearTimeout(id));
      return id;
    },
    listen(target, type, fn, options) {
      if (!alive) return;
      target.addEventListener(type, fn, options);
      own(() => target.removeEventListener(type, fn, options));
    },
    socket(url) {
      if (!alive) return undefined;
      const ws = new WebSocket(url);
      own(() => {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        ws.close();
      });
      return ws;
    },
    // A fetch whose page has gone never settles, nor does reading its body,
    // so nothing after an await paints into the next page's body.
    fetch(...args) {
      return quiet(
        window.fetch(...args).then((response) => {
          for (const read of ["json", "text", "arrayBuffer", "blob", "formData"]) {
            const original = response[read].bind(response);
            response[read] = () => quiet(original());
          }
          return response;
        }),
      );
    },
    onEnd: own,
    end() {
      if (!alive) return;
      alive = false;
      live.delete(life);
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
  live.add(life);
  return life;
}

export function endAll() {
  for (const life of [...live]) life.end();
}

if (typeof document !== "undefined") document.addEventListener("turbo:before-render", endAll);
