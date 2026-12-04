import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { linkRows, storyBook } from "../../app/assets/javascripts/term-links.js";

const SCREENS = JSON.parse(readFileSync(new URL("../fixtures/screens/claude-code-urls.json", import.meta.url), "utf8"));

const hrefs = (row) => [...row.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
const link = (href) => '<a class="term-link" href="' + href + '" target="_blank" rel="noopener noreferrer">';

describe("linkRows", () => {
  it("returns a row without links unchanged", () => {
    const rows = ['<span style="color:red">plain</span> text\n'];
    expect(linkRows(rows)).toEqual(rows);
  });

  it("links a URL, leaving the sentence's punctuation out", () => {
    const [row] = linkRows(["see https://example.com/a(b) (and https://example.com/c).\n"]);
    expect(hrefs(row)).toEqual(["https://example.com/a(b)", "https://example.com/c"]);
    expect(row).toContain(link("https://example.com/c") + "https://example.com/c</a>).\n");
  });

  it("puts one link around a URL that changes colour, without opening a span", () => {
    const [row] = linkRows(['x https://e.com/<span style="color:red">red</span> y\n']);
    expect(row).toBe("x " + link("https://e.com/red") + 'https://e.com/<span style="color:red">red</span></a> y\n');
  });

  it("escapes the text it rebuilds, and the URL in the href", () => {
    const [row] = linkRows(["&lt;https://e.com/?a=1&amp;b=2&gt;\n"]);
    expect(row).toBe("&lt;" + link("https://e.com/?a=1&amp;b=2") + "https://e.com/?a=1&amp;b=2</a>&gt;\n");
  });

  it("joins a URL the terminal wrapped onto the next row, linking each piece to the whole", () => {
    const rows = linkRows(["  a paragraph, whose rows fill.\n", "  see https://github.com/o/r/pu\n", "  ll/12/files).\n", "  and more\n"]);
    expect(hrefs(rows[1])).toEqual(["https://github.com/o/r/pull/12/files"]);
    expect(rows[2]).toBe("  " + link("https://github.com/o/r/pull/12/files") + "ll/12/files</a>).\n");
    expect(rows[3]).toBe("  and more\n");
  });

  it("does not join a URL that ends short of the screen's width, or a next row that starts with a word", () => {
    const short = linkRows(["x".repeat(60) + "\n", "see https://e.com/a\n", "  ll/12\n"]);
    expect(hrefs(short[1])).toEqual(["https://e.com/a"]);
    expect(short[2]).toBe("  ll/12\n");
    const word = linkRows(["x".repeat(20) + "\n", "see https://e.com/a\n", "  and\n"]);
    expect(hrefs(word[1])).toEqual(["https://e.com/a"]);
  });

  it("never joins a list's bullet or number onto a URL that ends at the edge", () => {
    const rows = linkRows(["x".repeat(19) + "\n", "see https://e.com/ab\n", "- next item\n", "2. second\n"]);
    expect(hrefs(rows[1])).toEqual(["https://e.com/ab"]);
    expect(rows[2]).toBe("- next item\n");
    expect(rows[3]).toBe("2. second\n");
  });

  it("joins only a next row that starts where the URL's row started its text, and is no longer", () => {
    const deeper = linkRows(["  see https://e.com/ab\n", "      cd/ef\n"]);
    expect(hrefs(deeper[0])).toEqual(["https://e.com/ab"]);
    expect(deeper[1]).toBe("      cd/ef\n");
    const longer = linkRows(["  see https://e.com/ab\n", "  cd/ef/and/a/much/longer/path\n"]);
    expect(hrefs(longer[0])).toEqual(["https://e.com/ab"]);
  });

  it("joins a URL Claude Code wrapped on a real screen, at its block's column rather than the screen's", () => {
    const rows = linkRows(SCREENS.wrappedUrl.map((row) => row + "\n"));
    const url = "http://localhost:21361/@fs/mnt/theta/trails/worktrees/playground-menu-bar-needs-a-redesign-a-l-10f6/packages/activerecord/dist/connection-adapters/sqlite3-adapter.js";
    expect(hrefs(rows[4])).toEqual([url]);
    expect(hrefs(rows[5])).toEqual([url]);
    expect(hrefs(rows[6])).toEqual([]);
  });

  it("never joins ordinary consecutive lines: a URL short of its block's margin, or a next row that is a URL of its own", () => {
    for (const [first, second, url] of [
      ["  PRs: https://github.com/o/r/pull/12", "  https://github.com/o/r/pull/9", "https://github.com/o/r/pull/12"],
      ["  See https://example.com/docs", "  v1.2 adds the flag.", "https://example.com/docs"],
      ["  Merged https://github.com/o/r/pull/12", "  app/foo.ts:12 changed", "https://github.com/o/r/pull/12"],
      ["● Opened https://github.com/o/r/pull/244", "  CI-fixer runs next.", "https://github.com/o/r/pull/244"],
    ]) {
      const rows = linkRows([first + "\n", second + "\n"]);
      expect(hrefs(rows[0])).toEqual([url]);
      expect(hrefs(rows[1])).not.toContain(url + second.trim().split(" ")[0]);
    }
    const own = linkRows(["  fills its block to here, 38 columns!\n", "  PRs: https://github.com/o/r/pull/12\n", "  https://github.com/o/r/pull/9\n"]);
    expect(hrefs(own[1])).toEqual(["https://github.com/o/r/pull/12"]);
    expect(hrefs(own[2])).toEqual(["https://github.com/o/r/pull/9"]);
  });

  it("leaves a real screen's command, wrapped at a space, as a URL and a path", () => {
    const rows = linkRows(SCREENS.commandNotWrapped.map((row) => row + "\n"));
    expect(hrefs(rows[4])).toEqual(["http://127.0.0.1:8650/dashboard"]);
    expect(hrefs(rows[5])).toEqual([]);
  });

  it("links owner/repo#N to GitHub", () => {
    const [row] = linkRows(["fixed in blazetrailsdev/trails#8670.\n"]);
    expect(hrefs(row)).toEqual(["https://github.com/blazetrailsdev/trails/issues/8670"]);
  });

  it("links a story id the book knows, and asks it about the ones it does not", () => {
    const asked = [];
    const book = { has: (id) => id === "known-story-id", ask: (id) => asked.push(id) };
    const [row] = linkRows(["see known-story-id and other-story-id\n"], book);
    expect(row).toContain('<a class="term-link" href="/story/known-story-id">known-story-id</a>');
    expect(asked).toEqual(["other-story-id"]);
  });
});

describe("storyBook", () => {
  it("refuses to start without the page's stories path", () => {
    expect(() => storyBook(async () => new Response("{}"), () => {})).toThrow(/data-stories-path/);
  });

  it("asks fleet/stories once per id, in one batch, and says when it learnt one", async () => {
    const urls = [];
    let learnt = 0;
    const fetcher = async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ "a-b-c": [{ id: "a-b-c" }], "x-y-z": [] }), { status: 200 });
    };
    const book = storyBook(fetcher, () => learnt++, "/fleet/stories");
    book.ask("a-b-c");
    book.ask("x-y-z");
    book.ask("a-b-c");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(urls).toEqual(["/fleet/stories?story[]=a-b-c&story[]=x-y-z"]);
    expect(book.has("a-b-c")).toBe(true);
    expect(book.has("x-y-z")).toBe(false);
    expect(learnt).toBe(1);
  });
});
