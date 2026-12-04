/*
 * Links in a terminal screen: http(s) URLs, `owner/repo#N`, and story ids the
 * page knows. A row is ringo's markup -- styled spans of escaped text -- and
 * the links go around those spans, never into them, so a URL that changes
 * colour halfway is one link.
 *
 * A URL the terminal wrapped carries on at the start of the next row, at the
 * column its row's text started in. Each
 * row still gets its own `<a>` (`paintScreen` redraws rows one at a time),
 * all of them to the whole URL.
 *
 * Cheap on the common poll: a row with no `://`, `#` or story-shaped word is
 * returned as it came after one regex test, and parsed rows are remembered.
 */

const RUN = /<span style="([^"<>]*)">([^<]*)<\/span>|([^<]+)/g;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#34": '"', nbsp: " " };
const decode = (t) => t.replace(/&(amp|lt|gt|quot|nbsp|#39|#34);/g, (_, n) => ENTITIES[n]);
const escText = (t) => t.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const escAttr = (t) => escText(t).replace(/"/g, "&quot;");

const CANDIDATE = /:\/\/|#\d/;
const CANDIDATE_STORY = /:\/\/|#\d|[a-z0-9]-[a-z0-9]+-[a-z0-9]/;
const URL_RE = /https?:\/\/[^\s<>"'`│]+/g;
const REF_RE = /(?<![\w./#-])([A-Za-z0-9][\w.-]*)\/([\w.-]+)#(\d+)\b/g;
const STORY_RE = /(?<![\w./#-])[a-z0-9]+(?:-[a-z0-9]+){2,}(?![\w/#-])/g;
const CONTINUES = /^(\s*)([^\s<>"'`│]+)/;
// A wrapped URL's next row starts with more URL, not a word of the sentence
// or a list's `-`, `*`, `2.` or `3)`.
const URL_ISH = /[/?=&%#._~\d-]/;
const LIST_MARK = /^(?:[-*•+]|\d+[.)])$/;
const TRAIL = /[.,;:!?'"]+$/;
// Where a row's text starts: past its indent and a bullet, a tool's `⎿`, a
// quote's `│` or `>`, or a list number. A wrapped line carries on there.
const TEXT_START = /^\s*(?:[●⏺⎿•*│>+-]\s+|\d+[.)]\s+)?/;
// A token that is a URL of its own never continues the one before it.
const OWN_URL = /^[a-z][\w+.-]*:\/\//i;
// A wrap fills its row to its block's right margin: the rows around it at the
// same text column, this many up and down, say where that margin is.
const BLOCK_ROWS = 8;
const MARGIN_SLACK = 2;

const parsed = new Map();
const PARSED_MAX = 6000;

/** `{ runs: [{ style, text }], plain }` for a row, or null for markup ringo does not write. */
function parse(row) {
  let hit = parsed.get(row);
  if (hit !== undefined) return hit;
  const body = row.endsWith("\n") ? row.slice(0, -1) : row;
  const runs = [];
  let covered = 0;
  for (const m of body.matchAll(RUN)) {
    covered += m[0].length;
    runs.push({ style: m[1] ?? null, text: decode(m[2] ?? m[3]) });
  }
  hit = covered === body.length ? { runs, plain: runs.map((r) => r.text).join("") } : null;
  if (parsed.size >= PARSED_MAX) parsed.clear();
  parsed.set(row, hit);
  return hit;
}

/** Trim what a sentence puts after a URL: punctuation, and a bracket it never opened. */
function trimUrl(url) {
  let u = url.replace(TRAIL, "");
  for (const [open, close] of [["(", ")"], ["[", "]"]]) {
    while (u.endsWith(close) && u.split(open).length < u.split(close).length) u = u.slice(0, -1).replace(TRAIL, "");
  }
  return u;
}

const NO_STORIES = { has: () => false, ask: null };

/**
 * The rows with their links in. `stories` answers `has(id)` for ids to link
 * to `/story/<id>`, and is told of each story-shaped word it does not know
 * yet with `ask(id)` (`storyBook`). Rows without links come back identical.
 */
export function linkRows(rows, stories = NO_STORIES) {
  const marks = rows.map(() => null);
  const candidate = stories.ask ? CANDIDATE_STORY : CANDIDATE;
  const add = (i, from, to, link) => (marks[i] ||= []).push({ from, to, link });
  // The longest row near `i` whose text starts at `indent`, `i` itself left
  // out: the margin a wrap there fills to. 0 when no row says.
  const margin = (i, indent) => {
    let widest = 0;
    for (let j = Math.max(0, i - BLOCK_ROWS); j <= Math.min(rows.length - 1, i + BLOCK_ROWS); j++) {
      const p = j === i ? null : parse(rows[j]);
      if (p && p.plain.trim() && TEXT_START.exec(p.plain)[0].length === indent) widest = Math.max(widest, p.plain.trimEnd().length);
    }
    return widest;
  };

  let carry = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!carry && !candidate.test(row)) continue;
    const p = parse(row);
    if (!p) {
      carry = null;
      continue;
    }
    const plain = p.plain;
    const taken = [];
    let next = null;
    // A URL that is its row's last text may carry on in the next row.
    const last = (end) => end === plain.trimEnd().length;

    /*
     * A wrapped URL fills its row to its block's margin (Claude Code wraps a
     * block at its own column, not the screen's). Its next row starts with
     * more URL, not a URL of its own, exactly where the URL's row started its
     * text, and is no longer than that row. Checked on real screens:
     * test/fixtures/screens/claude-code-urls.json.
     */
    if (carry) {
      const m = CONTINUES.exec(plain);
      const grows =
        !!m &&
        m[1].length === carry.indent &&
        URL_ISH.test(m[2]) &&
        !LIST_MARK.test(m[2]) &&
        !OWN_URL.test(m[2]) &&
        plain.trimEnd().length <= carry.end;
      if (grows) {
        const from = m[1].length;
        const to = from + m[2].length;
        carry.url += m[2];
        carry.parts.push([i, from, to]);
        taken.push([from, to]);
        carry.end = plain.trimEnd().length;
      }
      if (grows && last(taken[0][1])) next = carry;
      else finishGroup(carry, add);
    }

    for (const m of plain.matchAll(URL_RE)) {
      const from = m.index;
      const to = from + m[0].length;
      if (taken.some(([a, b]) => from < b && to > a)) continue;
      taken.push([from, to]);
      const indent = TEXT_START.exec(plain)[0].length;
      const group = { url: m[0], parts: [[i, from, to]], indent, end: to };
      const edge = margin(i, indent);
      if (last(to) && edge > 0 && Math.abs(to - edge) <= MARGIN_SLACK) next = group;
      else finishGroup(group, add);
    }
    for (const m of plain.matchAll(REF_RE)) {
      if (taken.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
      taken.push([m.index, m.index + m[0].length]);
      add(i, m.index, m.index + m[0].length, { href: "https://github.com/" + m[1] + "/" + m[2] + "/issues/" + m[3], external: true });
    }
    if (stories.ask) {
      for (const m of plain.matchAll(STORY_RE)) {
        if (!stories.has(m[0])) stories.ask(m[0]);
        if (!stories.has(m[0]) || taken.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
        add(i, m.index, m.index + m[0].length, { href: "/story/" + encodeURIComponent(m[0]), external: false });
      }
    }
    carry = next;
  }
  if (carry) finishGroup(carry, add);
  return rows.map((row, i) => (marks[i] ? render(row, parse(row), marks[i]) : row));
}

/** Once a URL's last row is known: trim its tail, and mark each of its parts. */
function finishGroup(group, add) {
  const url = group.url;
  const trimmed = trimUrl(url);
  let cut = url.length - trimmed.length;
  const parts = group.parts.map((p) => [...p]);
  for (let k = parts.length - 1; k >= 0 && cut > 0; k--) {
    const len = parts[k][2] - parts[k][1];
    const take = Math.min(len, cut);
    parts[k][2] -= take;
    cut -= take;
  }
  if (!/^https?:\/\/[^/]+/.test(trimmed)) return;
  const link = { href: trimmed, external: true };
  for (const [i, from, to] of parts) if (to > from) add(i, from, to, link);
}

/** `row` rebuilt from its runs with `marks` (ranges of its plain text) as links. */
function render(row, p, marks) {
  marks.sort((a, b) => a.from - b.from);
  let out = "";
  let at = 0;
  let m = 0;
  let open = null;
  const span = (style, text) => (style === null ? escText(text) : '<span style="' + style + '">' + escText(text) + "</span>");
  for (const run of p.runs) {
    let pos = 0;
    const text = run.text;
    while (pos < text.length) {
      const abs = at + pos;
      while (m < marks.length && marks[m].to <= abs) m++;
      const mark = m < marks.length && marks[m].from <= abs ? marks[m] : null;
      const stop = mark ? Math.min(mark.to - at, text.length) : Math.min(m < marks.length ? marks[m].from - at : text.length, text.length);
      if (mark !== open) {
        if (open) out += "</a>";
        if (mark) {
          out += '<a class="term-link" href="' + escAttr(mark.link.href) + '"' +
            (mark.link.external ? ' target="_blank" rel="noopener noreferrer"' : "") + ">";
        }
        open = mark;
      }
      out += span(run.style, text.slice(pos, stop));
      pos = stop;
    }
    at += text.length;
  }
  if (open) out += "</a>";
  return out + (row.endsWith("\n") ? "\n" : "");
}

/** Hovering one piece of a wrapped link lights all of them. */
export function linkHover(pre) {
  const lit = (event, on) => {
    const a = event.target instanceof Element ? event.target.closest("a.term-link") : null;
    if (!a) return;
    for (const other of pre.querySelectorAll('a.term-link[href="' + CSS.escape(a.getAttribute("href")) + '"]')) {
      other.classList.toggle("hover", on);
    }
  };
  pre.addEventListener("mouseover", (e) => lit(e, true));
  pre.addEventListener("mouseout", (e) => lit(e, false));
}

/** The most ids one `fleet/stories` request names (`FLEET_STORIES_MAX_REFS`). */
const ASK_MAX = 100;
const KNOWN_MAX = 20000;

/**
 * Which story-shaped words are stories, learnt from `fleet/stories?story[]=`
 * a batch at a time and remembered for the page's life, so a screen's ids are
 * asked about once. `learnt()` runs when a batch found any, to relink.
 */
export function storyBook(fetcher, learnt, path) {
  if (!path) throw new Error("storyBook needs the page's fleet/stories path (data-stories-path)");
  const known = new Set();
  const asked = new Set();
  let queue = [];
  let timer = null;
  async function flush() {
    timer = null;
    const ids = queue.splice(0, ASK_MAX);
    if (queue.length) timer = setTimeout(flush, 0);
    try {
      const response = await fetcher(path + "?" + ids.map((id) => "story[]=" + encodeURIComponent(id)).join("&"), {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return;
      const answer = await response.json();
      let found = false;
      for (const id of ids) {
        if (Array.isArray(answer[id]) && answer[id].length) {
          known.add(id);
          found = true;
        }
      }
      if (found) learnt();
    } catch {
      for (const id of ids) asked.delete(id);
    }
  }
  return {
    has: (id) => known.has(id),
    ask(id) {
      if (asked.has(id) || asked.size > KNOWN_MAX) return;
      asked.add(id);
      queue.push(id);
      timer ??= setTimeout(flush, 50);
    },
  };
}
