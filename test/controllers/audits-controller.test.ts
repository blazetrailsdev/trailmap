import { beforeEach, describe, expect, it } from "vitest";
import { StringIO } from "@blazetrails/ruby-compat";
import { AuditsController } from "../../app/controllers/audits-controller.ts";
import { RecordNotFound } from "@blazetrails/activerecord";
import { AUDIT_FILE_RE, Audit } from "../../app/models/audit.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import { GEARS } from "../../app/models/concerns/pager.ts";

/** `/audits`, `/audits/<file>` and `/audits/<file>/raw`, over audits with attached bodies. */
async function get(action: "index" | "show" | "raw", params: Record<string, string> = {}) {
  const tc = await controllerTestCase(AuditsController);
  await tc.get(action, { params });
  return tc.response;
}


beforeEach(async () => {
  const audits: [string, string, "md" | "html", string, string][] = [
    ["older-audit", "older audit", "md", "---\nkind: audit\n---\n# Older\n\nbody", "2026-08-01T00:00:00Z"],
    [
      "newer-audit",
      "newer audit",
      "md",
      "# Newer\n\n<script>alert(1)</script> [x](javascript:alert(1)) <img src=x onerror=alert(1)>",
      "2026-09-01T00:00:00Z",
    ],
    ["b-tie", "b tie", "html", "<!doctype html><p>raw html</p>", "2026-08-15T00:00:00Z"],
    ["a-tie", "a tie", "md", "# tie", "2026-08-15T00:00:00Z"],
  ];
  for (const [slug, title, format, body, writtenAt] of audits) {
    const audit = await Audit.create({ slug, title, format, repo: "blazetrailsdev/trails", written_at: writtenAt });
    await audit.body.attach({
      io: new StringIO(body),
      filename: `${slug}.${format}`,
      contentType: format === "md" ? "text/markdown" : "text/html",
    });
  }
});

describe("AuditsController", () => {
  it("lists the audits newest first, ties newest-created first", async () => {
    const body = (await get("index")).body;
    const order = [...body.matchAll(/href="\/audits\/([^"]+)"/g)].map((m) => decodeURIComponent(m[1]!));
    expect(order).toEqual([
      "newer-audit-20260901T000000Z.md",
      "a-tie-20260815T000000Z.md",
      "b-tie-20260815T000000Z.html",
      "older-audit-20260801T000000Z.md",
    ]);
    expect(body).toContain('<article class="markdown audits-doc">');
    expect(body).not.toContain("<iframe");
  });

  it("names an audit whose file is missing and still renders the page", async () => {
    const audit = (await Audit.findBy({ slug: "older-audit" }))!;
    const blob = (await (await audit.body.attachment)!.blob)!;
    await blob.service.delete(blob.key);

    const response = await get("show", { id: "older-audit-20260801T000000Z.md" });

    expect(response.status).toBe(200);
    expect(response.body).toContain("The report <code>older-audit-20260801T000000Z.md</code> could not be read: its file is missing.");
  });

  it("renders a markdown audit inline, escaped", async () => {
    const body = (await get("show", { id: "newer-audit-20260901T000000Z.md" })).body;
    expect(body).toContain("<h1>Newer</h1>");
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).not.toContain("<iframe");
  });

  it("frames an html audit, sandboxed with its scripts on, rather than inlining it", async () => {
    const body = (await get("show", { id: "b-tie-20260815T000000Z.html" })).body;
    expect(body).toContain('<iframe sandbox="allow-scripts" src="/audits/b-tie-20260815T000000Z.html/raw"');
    expect(body).not.toContain("allow-same-origin");
    expect(body).not.toContain("raw html");
  });

  it("puts the open audit, markdown or html, under the fullscreen toggle", async () => {
    for (const file of ["b-tie-20260815T000000Z.html", "a-tie-20260815T000000Z.md"]) {
      const body = (await get("show", { id: file })).body;
      expect(body, file).toMatch(/<div class="audits-viewer" data-audit-viewer>\s*<div class="audits-fs"><button type="button" class="btn btn-sm" data-audit-fullscreen hidden>/);
      expect(body, file).toMatch(/<script src="[^"]*audits[^"]*\.js" type="module">/);
    }
  });

  it("opens the audit its own url names", async () => {
    const body = (await get("show", { id: "a-tie-20260815T000000Z.md" })).body;
    expect(body).toContain("<h1>tie</h1>");
    expect(body).toMatch(/class="audit-item active" href="\/audits\/a-tie-20260815T000000Z.md"/);
  });

  it("404s an audit url the list does not hold", async () => {
    // A malformed name never gets here — the route refuses it (test/routes.test.ts).
    await expect(get("show", { id: "missing-20260815T000000Z.md" })).rejects.toThrow(RecordNotFound);
  });

  it("renders a markdown audit into the shell, without its frontmatter", async () => {
    const response = await get("raw", { id: "older-audit-20260801T000000Z.md" });
    expect(response.status).toBe(200);
    expect(response.body).toContain("<title>older audit</title>");
    expect(response.body).toContain("<h1>Older</h1>");
    expect(response.body).not.toContain("kind: audit");
    expect(response.body).not.toContain('<nav class="nav">');
  });

  it("escapes raw html and refuses a javascript: link in a markdown audit", async () => {
    const body = (await get("raw", { id: "newer-audit-20260901T000000Z.md" })).body;
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(body).not.toContain("<script>");
    expect(body).not.toContain('href="javascript:');
  });

  it("serves every audit sandboxed to an opaque origin, scripts allowed", async () => {
    for (const file of ["b-tie-20260815T000000Z.html", "a-tie-20260815T000000Z.md"]) {
      const response = await get("raw", { id: file });
      expect(response.getHeader("Content-Security-Policy"), file).toBe("sandbox allow-scripts");
    }
  });

  it("serves an html audit exactly as written", async () => {
    const response = await get("raw", { id: "b-tie-20260815T000000Z.html" });
    expect(response.status).toBe(200);
    expect(response.body).toBe("<!doctype html><p>raw html</p>");
  });

  it("raw 404s an audit whose file is missing", async () => {
    const audit = (await Audit.findBy({ slug: "b-tie" }))!;
    const blob = (await (await audit.body.attachment)!.blob)!;
    await blob.service.delete(blob.key);

    const response = await get("raw", { id: "b-tie-20260815T000000Z.html" });

    expect(response.status).toBe(404);
    expect(String(response.getHeader("Content-Type"))).toMatch(/^text\/plain/);
    expect(response.body).toBe("The report b-tie-20260815T000000Z.html could not be read: its file is missing.");
  });

  it("404s a well-formed name with no audit", async () => {
    await expect(get("raw", { id: "missing-20260815T000000Z.md" })).rejects.toThrow(RecordNotFound);
  });
});

describe("AuditsController, an audit of several passes", () => {
  // `arel` on production: six reports under one slug, another audit between them.
  beforeEach(async () => {
    const passes: [string, "md" | "html", string, string][] = [
      ["sweep", "md", "# Sweep one", "2026-08-10T00:00:00Z"],
      ["sweep", "md", "# Sweep two", "2026-08-20T00:00:00Z"],
      ["sweep", "html", "<!doctype html><p>sweep three</p>", "2026-09-02T00:00:00Z"],
    ];
    for (const [slug, format, body, writtenAt] of passes) {
      const audit = await Audit.create({ slug, format, repo: "blazetrailsdev/trails", written_at: writtenAt });
      await audit.body.attach({ io: new StringIO(body), filename: `${slug}.${format}`, contentType: "text/plain" });
    }
    // The same slug in another repository is another audit.
    await Audit.create({ slug: "sweep", format: "md", repo: "blazetrailsdev/trailmap", written_at: "2026-07-01T00:00:00Z" });
  });

  const rows = (body: string) =>
    [...body.matchAll(/<a class="audit-item( active)?" href="\/audits\/([^"]+)">([\s\S]*?)<\/a>/g)].map((m) => [
      m[2]!,
      m[1] !== undefined,
      /(\d+) passes/.exec(m[3]!)?.[1] ?? null,
    ]);
  const passLinks = (body: string) =>
    [...body.matchAll(/<a class="audit-pass( active)?" href="\/audits\/([^"]+)"[^>]*>(\d+)<\/a>/g)].map((m) => [
      Number(m[3]),
      m[2]!,
      m[1] !== undefined,
    ]);

  it("lists one row per audit, at its latest pass, and opens that pass", async () => {
    const body = (await get("index")).body;
    expect(rows(body)).toEqual([
      ["sweep-20260902T000000Z.html", true, "3"],
      ["newer-audit-20260901T000000Z.md", false, null],
      ["a-tie-20260815T000000Z.md", false, null],
      ["b-tie-20260815T000000Z.html", false, null],
      ["older-audit-20260801T000000Z.md", false, null],
      ["sweep-20260701T000000Z.md", false, null],
    ]);
    expect(body).toMatch(/Audits <span class="muted">6<\/span>/);
    expect(body).toContain('src="/audits/sweep-20260902T000000Z.html/raw"');
  });

  it("numbers the open audit's passes oldest first and marks the latest", async () => {
    const body = (await get("index")).body;
    expect(passLinks(body)).toEqual([
      [1, "sweep-20260810T000000Z.md", false],
      [2, "sweep-20260820T000000Z.md", false],
      [3, "sweep-20260902T000000Z.html", true],
    ]);
    expect(body).toContain("latest of 3");
    expect(body).not.toContain("An earlier pass.");
  });

  it("opens an earlier pass at its own url, under its audit's row, pointing at the latest", async () => {
    const body = (await get("show", { id: "sweep-20260820T000000Z.md" })).body;
    expect(body).toContain("<h1>Sweep two</h1>");
    expect(rows(body)[0]).toEqual(["sweep-20260902T000000Z.html", true, "3"]);
    expect(passLinks(body).map(([n, , active]) => [n, active])).toEqual([[1, false], [2, true], [3, false]]);
    expect(body).toMatch(/An earlier pass\.<\/span>\s*<a href="\/audits\/sweep-20260902T000000Z.html">Open the latest<\/a>/);
  });

  it("lists no passes for an audit submitted once", async () => {
    const body = (await get("show", { id: "newer-audit-20260901T000000Z.md" })).body;
    expect(body).not.toContain('class="audit-passes"');
  });
});

describe("auditFileRe", () => {
  it("is ringo's pattern", () => {
    for (const ok of ["a.md", "A-b_c.d.html", "0.md"]) expect(AUDIT_FILE_RE.test(ok), ok).toBe(true);
    for (const bad of [".x.md", "-x.md", "x.txt", "x/y.md", "x\\y.md", "x.md\n", "x.mdx", ".."]) {
      expect(AUDIT_FILE_RE.test(bad), bad).toBe(false);
    }
  });
});

describe("Audit", () => {
  it("is a record on Base with an attached body", async () => {
    const audit = await Audit.find("a-tie-20260815T000000Z.md");
    expect(audit).toBeInstanceOf(Audit);
    expect(audit.isPersisted()).toBe(true);
    expect(audit.title).toBe("a tie");
    expect(await audit.size()).toBe(5);
    expect(audit.when.utc().iso8601()).toBe("2026-08-15T00:00:00Z");
    expect(Audit.modelName.name).toBe("Audit");
  });

  it("orders newest first, ties in id order", async () => {
    expect((await Audit.newestFirst().toArray()).map((a) => a.toParam())).toEqual([
      "newer-audit-20260901T000000Z.md",
      "a-tie-20260815T000000Z.md",
      "b-tie-20260815T000000Z.html",
      "older-audit-20260801T000000Z.md",
    ]);
  });

  it("gathers audits into their passes, by repo and slug, in the order given", async () => {
    for (const [repo, writtenAt] of [["blazetrailsdev/trails", "2026-08-10T00:00:00Z"], ["blazetrailsdev/trails", "2026-09-02T00:00:00Z"], ["blazetrailsdev/trailmap", "2026-08-16T00:00:00Z"]]) {
      await Audit.create({ slug: "a-tie", format: "md", repo, written_at: writtenAt });
    }
    const groups = Audit.byPasses(await Audit.newestFirst().toArray());
    expect(groups.map((group) => group.map((a) => `${a.repo} ${a.toParam()}`))).toEqual([
      ["blazetrailsdev/trails a-tie-20260902T000000Z.md", "blazetrailsdev/trails a-tie-20260815T000000Z.md", "blazetrailsdev/trails a-tie-20260810T000000Z.md"],
      ["blazetrailsdev/trails newer-audit-20260901T000000Z.md"],
      ["blazetrailsdev/trailmap a-tie-20260816T000000Z.md"],
      ["blazetrailsdev/trails b-tie-20260815T000000Z.html"],
      ["blazetrailsdev/trails older-audit-20260801T000000Z.md"],
    ]);
    const latest = await Audit.find("a-tie-20260902T000000Z.md");
    expect((await latest.passes().toArray()).map((a) => a.toParam())).toEqual(groups[0]!.map((a) => a.toParam()));
    expect(Audit.byPasses([])).toEqual([]);
    const once = await Audit.find("newer-audit-20260901T000000Z.md");
    expect((await once.passes().toArray()).map((a) => a.id)).toEqual([once.id]);
  });

  it("finds by the legacy filename, raising RecordNotFound", async () => {
    expect((await Audit.find("b-tie-20260815T000000Z.html")).slug).toBe("b-tie");
    for (const name of ["missing-20260815T000000Z.md", "b-tie-20260815T000000Z.md", "a-tie.md", "../secret.md", "a-tie-20261332T000000Z.md"]) {
      const error = await Audit.find(name).catch((e: unknown) => e);
      expect(error, name).toBeInstanceOf(RecordNotFound);
      expect((error as RecordNotFound).message).toBe(`Couldn't find Audit with 'name'=${name}`);
      expect(error).toMatchObject({ model: "Audit", primaryKey: "name", id: name });
    }
  });

  it("answers its filename as its param, and whether it is html", async () => {
    const html = await Audit.find("b-tie-20260815T000000Z.html");
    expect(html.toParam()).toBe("b-tie-20260815T000000Z.html");
    expect(html.isHtml()).toBe(true);
    expect((await Audit.find("older-audit-20260801T000000Z.md")).isHtml()).toBe(false);
  });

  it("titles an audit with no title from its slug", async () => {
    const audit = await Audit.create({ slug: "parity-sweep", format: "md", written_at: "2026-10-27T10:15:00Z" });
    expect(audit.title).toBe("parity sweep");
  });

  it("finds an audit written at a fraction of a second by the second its name stamps", async () => {
    await Audit.create({ slug: "precise", title: "p", format: "md", written_at: "2026-10-27T10:15:00.750Z" });
    expect((await Audit.find("precise-20261027T101500Z.md")).slug).toBe("precise");
  });

  it("reads its body", async () => {
    expect(await (await Audit.find("a-tie-20260815T000000Z.md")).read()).toBe("# tie");
  });
});

describe("AuditsController, geared side list", () => {
  beforeEach(async () => {
    // Older than every fixture above, so they sort after the first page's.
    for (let n = 0; n < GEARS[0]!; n += 1) {
      const day = String(1 + (n % 28)).padStart(2, "0");
      const hour = String(Math.floor(n / 28)).padStart(2, "0");
      const audit = await Audit.create({ slug: `bulk-${n}`, title: `bulk ${n}`, format: "md", repo: "blazetrailsdev/trails", written_at: `2026-07-${day}T${hour}:00:00Z` });
      await audit.body.attach({ io: new StringIO(`# bulk ${n}`), filename: `bulk-${n}.md`, contentType: "text/markdown" });
    }
  });

  it("lists the first gear of audits and counts them all", async () => {
    const body = (await get("index")).body;
    expect(body.match(/class="audit-item/g)).toHaveLength(GEARS[0]!);
    expect(body).toContain('rel="next" href="/audits?page=2"');
  });

  it("opens the list on the page holding the open audit, and pages it under that audit's url", async () => {
    const oldest = (await Audit.newestFirst().toArray()).at(-1)!;
    const body = (await get("show", { id: oldest.toParam() })).body;
    expect(body).toContain("page 2 of 2");
    expect(body).toContain('class="audit-item active"');
    expect(body).toContain(`rel="prev" href="/audits/${oldest.toParam()}?page=1"`);
  });

  it("opens the first audit of a requested page, so the open audit is a row beside it", async () => {
    const groups = Audit.byPasses(await Audit.newestFirst().toArray());
    const firstOfPage2 = groups[GEARS[0]!]![0]!;
    const body = (await get("index", { page: "2" })).body;
    expect(body).toContain("page 2 of 2");
    expect(body).toContain(`class="audit-item active" href="/audits/${firstOfPage2.toParam()}"`);
  });

  it("lets an explicit page= override the page holding the open audit", async () => {
    const oldest = (await Audit.newestFirst().toArray()).at(-1)!;
    const body = (await get("show", { id: oldest.toParam(), page: "1" })).body;
    expect(body).toContain("page 1 of 2");
    expect(body).not.toContain('class="audit-item active"');
    expect(body).toContain(`rel="next" href="/audits/${oldest.toParam()}?page=2"`);
  });
});
