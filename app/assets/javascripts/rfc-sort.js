// The RFC list's sort menu: choosing an option follows its link, so the
// default sort stays off the URL. Without JavaScript the form's button submits.
//
// Under Turbo Drive this module runs again on every render, a restored
// snapshot included (application.js), so binding once per run binds each body.

function bind() {
  for (const select of document.querySelectorAll("select[data-sort-menu]")) {
    select.addEventListener("change", () => {
      const href = select.options[select.selectedIndex]?.dataset.href;
      if (!href) return;
      if (window.Turbo) window.Turbo.visit(href);
      else window.location.assign(href);
    });
  }
}

bind();
