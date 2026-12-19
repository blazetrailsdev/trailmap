// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { draw, installHeaderSearch, markMatches, run, SEARCH_KINDS, searchRows } from "../../app/assets/javascripts/header-search.js";

/** `header-search.js`: the modal reads the `/search` page's own rows. */
describe("searchRows", () => {
  const page = (inner: string) => `<html><body><nav></nav><main><div class="wrap">${inner}</div></main></body></html>`;

  it("takes the rows and the count from the results box, up to the cap", () => {
    const rows = Array.from({ length: 5 }, (_, i) => `<div class="item-row"><a href="/stories/s${i}">s${i}</a></div>`).join("");
    const found = searchRows(page(`<div class="box"><div class="box-header"><span>5 results for <strong>x</strong></span></div>${rows}</div>`), 3);
    expect(found?.rows).toHaveLength(3);
    expect(found?.rows[0]).toContain('href="/stories/s0"');
    expect(found?.count).toBe("5 results for x");
  });

  it("carries the empty message when nothing matched", () => {
    const found = searchRows(page('<div class="box"><div class="box-header">0 results</div><div class="empty">Nothing mentions <strong>zz</strong>.</div></div>'));
    expect(found?.rows).toEqual([]);
    expect(found?.empty).toContain("Nothing mentions");
  });

  it("is empty for a page with no results box", () => {
    expect(searchRows(page('<form class="search-form"></form>'))).toEqual({ rows: [], kinds: [], count: "", empty: "" });
  });

  it("reads each row's kind from its tag, capping each kind on its own", () => {
    const row = (tag: string, i: number) => `<div class="item-row"><a class="row-title" href="/x${i}">x${i}</a><span class="tag">${tag}</span></div>`;
    const rows = [row("RFC", 0), row("story", 1), row("story", 2), row("RFC", 3), row("story", 4)].join("");
    const found = searchRows(page(`<div class="box"><div class="box-header">5 results</div>${rows}</div>`), 2);
    expect(found.kinds).toEqual(["rfc", "story", "story", "rfc"]);
  });
});

describe("markMatches", () => {
  it("marks every match, whatever its case, and leaves the rest as text", () => {
    const el = document.createElement("span");
    el.innerHTML = "Serialize the <b>serializer</b>";
    markMatches(el, "SERIAL");
    expect(el.innerHTML).toBe("<mark>Serial</mark>ize the <b><mark>serial</mark>izer</b>");
  });
});

const DOM = `
  <form class="nav-search"><input name="q"></form>
  <button id="other">x</button><input id="field">
  <dialog id="headerSearch" data-action="/search"><form><input name="q"><button type="button" class="palette-cancel" data-header-search-close>Cancel</button></form><div class="palette-scopes" hidden></div><div class="header-search-count"></div><div class="palette-body"></div><a class="header-search-all" href="#" hidden>All results</a></dialog>`;
const RESULT = '<main><div class="box"><div class="box-header">1 result</div><div class="item-row"><a href="/stories/x">x</a></div></div></main>';

function setup() {
  document.body.innerHTML = DOM;
  const dialog = document.getElementById("headerSearch") as HTMLDialogElement;
  dialog.showModal = function () { this.setAttribute("open", ""); };
  dialog.close = function () { this.removeAttribute("open"); };
  const fetchMock = vi.fn(async () => new Response(RESULT));
  vi.stubGlobal("fetch", fetchMock);
  return { dialog, fetchMock, header: document.querySelector(".nav-search input") as HTMLInputElement };
}

const key = (target: Element, k = "/") => target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

describe("installHeaderSearch", () => {
  installHeaderSearch(document);
  afterEach(() => vi.unstubAllGlobals());

  it("does not open on focus alone", () => {
    const { dialog, header } = setup();
    header.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("opens on a click and fills from /search, keeping the last query when the header is empty", async () => {
    const { dialog, header, fetchMock } = setup();
    (dialog.querySelector("input") as HTMLInputElement).value = "serialize";
    header.click();
    expect(dialog.hasAttribute("open")).toBe(true);
    await vi.waitFor(() => expect(dialog.querySelector(".palette-body .item-row")).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledWith("/search?q=serialize", expect.anything());
    expect((dialog.querySelector(".header-search-all") as HTMLAnchorElement).hidden).toBe(false);
  });

  it("carries text typed into the header into the modal", () => {
    const { dialog, header } = setup();
    header.value = "has_many";
    header.dispatchEvent(new Event("input", { bubbles: true }));
    expect(dialog.hasAttribute("open")).toBe(true);
    const input = dialog.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("has_many");
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8]);
  });

  it("selects the kept query when opened with no seed, so typing replaces it", () => {
    const { dialog, header } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "serialize";
    header.click();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 9]);
  });

  it("waits for an IME composition to end before carrying it over", () => {
    const { dialog, header } = setup();
    header.value = "に";
    header.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    expect(dialog.hasAttribute("open")).toBe(false);
    header.value = "日本";
    header.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(dialog.hasAttribute("open")).toBe(true);
    expect((dialog.querySelector("input") as HTMLInputElement).value).toBe("日本");
  });

  it("closes on one Esc even with text in its box", () => {
    const { dialog, header } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "serialize";
    header.click();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
    expect(dialog.hasAttribute("open")).toBe(true);
    key(input, "Escape");
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("opens on / outside a field, not inside one, and not over another open dialog", () => {
    const { dialog } = setup();
    key(document.getElementById("field")!);
    expect(dialog.hasAttribute("open")).toBe(false);
    const other = document.createElement("dialog");
    other.setAttribute("open", "");
    document.body.append(other);
    key(document.getElementById("other")!);
    expect(dialog.hasAttribute("open")).toBe(false);
    other.remove();
    key(document.getElementById("other")!);
    expect(dialog.hasAttribute("open")).toBe(true);
  });

  it("closes on Cancel, a result link, the backdrop, a submit and Turbo's cache snapshot", () => {
    const { dialog, header } = setup();
    const reopen = () => { header.click(); expect(dialog.hasAttribute("open")).toBe(true); };
    reopen(); (dialog.querySelector(".palette-cancel") as HTMLButtonElement).click();
    expect(dialog.hasAttribute("open")).toBe(false);
    reopen(); (dialog.querySelector("a") as HTMLAnchorElement).click();
    expect(dialog.hasAttribute("open")).toBe(false);
    reopen(); dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(dialog.hasAttribute("open")).toBe(false);
    reopen(); dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(dialog.hasAttribute("open")).toBe(false);
    reopen(); document.dispatchEvent(new Event("turbo:before-cache"));
    expect(dialog.hasAttribute("open")).toBe(false);
  });
});

describe("run", () => {
  it("drops an answer that arrives after the box was cleared", async () => {
    const { dialog } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    let answer!: (r: Response) => void;
    input.value = "serialize";
    const pending = run(dialog, () => new Promise((resolve) => { answer = resolve; }));
    input.value = "";
    await run(dialog);
    answer(new Response(RESULT));
    await pending;
    expect(dialog.querySelector(".palette-body")!.innerHTML).toBe("");
  });

  it("says so on a failed or refused search and keeps the full-page link", async () => {
    const { dialog } = setup();
    (dialog.querySelector("input") as HTMLInputElement).value = "serialize";
    await run(dialog, async () => { throw new TypeError("offline"); });
    expect(dialog.querySelector(".palette-body .empty")?.textContent).toContain("did not answer");
    await run(dialog, async () => new Response("boom", { status: 500 }));
    expect(dialog.querySelector(".palette-body .empty")?.textContent).toContain("did not answer");
    expect((dialog.querySelector(".header-search-all") as HTMLAnchorElement).hidden).toBe(false);
  });
});

describe("the modal's groups, scopes and picking", () => {
  const ROWS =
    '<main><div class="box"><div class="box-header">3 results</div>' +
    '<div class="item-row"><a class="row-title" href="/rfcs/1">Serialize RFC</a><span class="tag">RFC</span></div>' +
    '<div class="item-row"><a class="row-title" href="/story/a">serialize a</a><span class="tag">story</span></div>' +
    '<div class="item-row"><a class="row-title" href="/story/b">serialize b</a><span class="tag">story</span></div></div></main>';

  async function shown() {
    const { dialog } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "serial";
    await run(dialog, async () => new Response(ROWS));
    return { dialog, input };
  }

  it("groups the rows by kind under chips with their counts, the match marked", async () => {
    const { dialog } = await shown();
    expect([...dialog.querySelectorAll(".palette-group")].map((g) => g.textContent)).toEqual(["RFCs", "Stories"]);
    expect([...dialog.querySelectorAll(".chip")].map((c) => c.textContent)).toEqual(["All", "RFCs 1", "Stories 2"]);
    expect(dialog.querySelector(".row-title mark")?.textContent).toBe("Serial");
  });

  it("keeps only the chip's kind", async () => {
    const { dialog } = await shown();
    (dialog.querySelector('[data-header-search-scope="story"]') as HTMLElement).click();
    expect([...dialog.querySelectorAll(".row-title")].map((a) => a.getAttribute("href"))).toEqual(["/story/a", "/story/b"]);
    expect(dialog.querySelector('[data-header-search-scope="story"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("picks a row with the arrows and opens it on Enter; with none picked Enter is left to the form", async () => {
    const { dialog, input } = await shown();
    const enter = () => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(enter()).toBe(false);
    key(input, "ArrowDown");
    key(input, "ArrowDown");
    expect(dialog.querySelector('[aria-selected="true"] a')?.getAttribute("href")).toBe("/story/a");
    expect(input.getAttribute("aria-activedescendant")).toBe("header-search-opt-1");
    key(input, "ArrowUp");
    key(input, "ArrowUp");
    expect(dialog.querySelector('[aria-selected="true"] a')?.getAttribute("href")).toBe("/story/b");
    const opened = vi.fn((event: Event) => event.preventDefault());
    dialog.querySelector('[aria-selected="true"] a')!.addEventListener("click", opened);
    expect(enter()).toBe(true);
    expect(opened).toHaveBeenCalled();
  });
});

describe("draw", () => {
  it("draws nothing and hides the chips before any answer, in SEARCH_KINDS' order", () => {
    const { dialog } = setup();
    draw(dialog);
    expect((dialog.querySelector(".palette-scopes") as HTMLElement).hidden).toBe(true);
    expect(dialog.querySelector(".palette-body")!.innerHTML).toBe("");
    expect(dialog.querySelector("input")!.hasAttribute("aria-activedescendant")).toBe(false);
    expect(SEARCH_KINDS.map(([kind]) => kind)).toEqual(["rfc", "story"]);
  });
});

describe("the review's cases", () => {
  const row = (href: string, tag: string) => `<div class="item-row"><a class="row-title" href="${href}">${href}</a><span class="tag">${tag}</span></div>`;
  const page = (...rows: string[]) => `<main><div class="box"><div class="box-header">${rows.length} results</div>${rows.join("")}</div></main>`;

  it("falls back to All when the picked kind has no rows in a new answer, and opens on All", async () => {
    const { dialog, header } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "x";
    await run(dialog, async () => new Response(page(row("/rfc/1", "RFC"), row("/story/a", "story"))));
    (dialog.querySelector('[data-header-search-scope="rfc"]') as HTMLElement).click();
    await run(dialog, async () => new Response(page(row("/story/b", "story"))));
    expect(dialog.querySelector('[aria-pressed="true"]')?.getAttribute("data-header-search-scope")).toBe("all");
    expect([...dialog.querySelectorAll(".row-title")].map((a) => a.getAttribute("href"))).toEqual(["/story/b"]);
    key(input, "ArrowDown");
    expect(dialog.querySelector('[aria-selected="true"] a')?.getAttribute("href")).toBe("/story/b");
    dialog.dataset.scope = "story";
    dialog.close();
    header.click();
    expect(dialog.dataset.scope).toBe("all");
  });

  it("drops a picked row the moment the query changes, so Enter submits the new query", async () => {
    const { dialog } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "x";
    await run(dialog, async () => new Response(page(row("/story/a", "story"))));
    key(input, "ArrowDown");
    input.value = "xy";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(dialog.querySelector('[aria-selected="true"]')).toBeNull();
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
  });

  it("puts the group whose best row ranks first on top", async () => {
    const { dialog } = setup();
    (dialog.querySelector("input") as HTMLInputElement).value = "x";
    await run(dialog, async () => new Response(page(row("/story/a", "story"), row("/rfc/1", "RFC"))));
    expect([...dialog.querySelectorAll(".palette-group")].map((g) => g.textContent)).toEqual(["Stories", "RFCs"]);
  });

  it("is a listbox only while it holds rows, the count line outside it", async () => {
    const { dialog } = setup();
    const body = dialog.querySelector(".palette-body")!;
    (dialog.querySelector("input") as HTMLInputElement).value = "x";
    await run(dialog, async () => new Response(page(row("/story/a", "story"))));
    expect(body.getAttribute("role")).toBe("listbox");
    expect(body.querySelector(".header-search-count")).toBeNull();
    expect(dialog.querySelector(".header-search-count")?.textContent).toBe("1 results");
    await run(dialog, async () => { throw new TypeError("offline"); });
    expect(body.hasAttribute("role")).toBe(false);
    expect(dialog.querySelector(".header-search-count")?.textContent).toBe("");
  });
});

describe("reopening after a pick", () => {
  it("drops the pick at once, so typing then Enter submits while the fetch is pending", async () => {
    const { dialog, header } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "x";
    await run(dialog, async () => new Response('<main><div class="box"><div class="box-header">1</div><div class="item-row"><a class="row-title" href="/story/a">a</a><span class="tag">story</span></div></div></main>'));
    expect(input.getAttribute("aria-expanded")).toBe("true");
    key(input, "ArrowDown");
    dialog.close();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    header.click();
    expect(dialog.querySelector('[aria-selected="true"]')).toBeNull();
    input.value = "xy";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
  });
});

describe("a pick made while a search is pending", () => {
  it("does not carry over to the new answer", async () => {
    const { dialog } = setup();
    const input = dialog.querySelector("input") as HTMLInputElement;
    const one = (href: string) => `<main><div class="box"><div class="box-header">1</div><div class="item-row"><a class="row-title" href="${href}">a</a><span class="tag">story</span></div></div></main>`;
    input.value = "x";
    await run(dialog, async () => new Response(one("/story/a")));
    let answer!: (r: Response) => void;
    input.value = "xy";
    const pending = run(dialog, () => new Promise((resolve) => { answer = resolve; }));
    key(input, "ArrowDown");
    answer(new Response(one("/story/b")));
    await pending;
    expect(dialog.querySelector('[aria-selected="true"]')).toBeNull();
  });
});
