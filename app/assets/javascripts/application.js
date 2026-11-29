// Turbo Drive: links and forms navigate by fetch and swap <body>, keeping the
// head (stylesheet, this script) loaded.
//
// A page's own module script sits in its <body>, and Turbo runs a body's
// scripts on each render, but a module URL already in the document's module
// map is never executed again. So before each render the new body's module
// scripts get a fresh `turbo` query: the module runs again, on every visit and
// on Back, while what it imports stays loaded once. What a run starts it owns
// through page-life.js, which ends it on the same event.
//
// A page whose script cannot do that (parity-draw.js, vendored from ringo)
// still opts out with a turbo-visit-control "reload" meta, both ways. Turbo
// reloads when it arrives at one. Leaving one must be a full load too, or its
// timers and listeners outlive its body: data-turbo="false" on <body> hands
// every link and form on it back to the browser, and Back and Forward, which
// that does not cover, reload below.
import "@hotwired/turbo";

const reloadOnly = () =>
  document.head.querySelector('meta[name="turbo-visit-control"][content="reload"]') !== null;

if (reloadOnly()) document.body.dataset.turbo = "false";

document.addEventListener("turbo:visit", (event) => {
  if (event.detail.action === "restore" && reloadOnly()) window.location.reload();
});

let renders = 0;

export function rekeyModuleScripts(body, base = window.location.href) {
  renders += 1;
  for (const script of body.querySelectorAll('script[type="module"][src]')) {
    const url = new URL(script.getAttribute("src"), base);
    url.searchParams.set("turbo", String(renders));
    script.setAttribute("src", url.pathname + url.search);
  }
}

document.addEventListener("turbo:before-render", (event) => rekeyModuleScripts(event.detail.newBody));
