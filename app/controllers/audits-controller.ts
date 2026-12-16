import { htmlSafe } from "@blazetrails/activesupport";
import { ApplicationController } from "./application-controller.ts";
import { Audit } from "../models/audit.ts";
import { renderMarkdown, unreadableMessage, unreadableReport } from "../helpers/markdown-helper.ts";
import { FileNotFoundError } from "@blazetrails/activestorage";
import { stripFrontmatter } from "../models/concerns/document.ts";
import { sliceOf, pageHolding, pagerFor, requestedPage } from "../models/concerns/pager.ts";

/**
 * `/audits` — the agent-written progress reports, newest first;
 * `/audits/<file>`, the list with one of them open; and
 * `/audits/<file>/raw`, one report on its own.
 *
 * An audit is often several passes, each its own report under the same
 * `(repo, slug)` (`Audit.byPasses`). The list has one row per audit, which
 * opens its latest pass; the open audit lists its passes, and an earlier one
 * keeps its own `/audits/<file>`. Ported from ringo's
 * `webhook/audits.go`; ringo's `/audits/view/<file>` redirects to `raw`.
 *
 * The filename is checked by the route (config/audit-files.ts), so a bad name
 * never reaches an action, and a well-formed one naming no audit is
 * `RecordNotFound`, a 404 — ringo answers the first with a 400; Rails does not
 * tell the two apart.
 *
 * The open report has a fullscreen toggle (`audits.js`), as ringo's does.
 *
 * Read-only, and audits only: ringo's page also lists grade report cards and
 * RFC refinements, and carries the "Generate report card" trigger. The cards
 * read `stats.db`, which RFC 0136 leaves Go-owned, so those stay on ringo.
 */
export class AuditsController extends ApplicationController {
  /**
   * The list and an audit's page are HTML, whatever the id's extension says.
   * Rails 8.1 registers `text/markdown` as `:md`, and with no `format` param
   * (the route says `format: false`) a request takes its format from the
   * path's extension: `/audits/a.md` would otherwise look for an `md`
   * template. `raw` ends in `/raw`, so it never sees the id's extension.
   */
  static {
    this.beforeAction(
      function (this: AuditsController) {
        this.request.format = "html";
      },
      { only: ["index", "show"] },
    );
  }

  /**
   * The list, with the newest audit on the requested page open on its latest
   * pass: `?page=3` opens that page's first audit, so the open audit is
   * always a row of the list beside it.
   */
  async index(): Promise<void> {
    const groups = Audit.byPasses(await Audit.newestFirst().toArray());
    const pager = pagerFor(groups.length, requestedPage(this.params.get("page")), () => "");
    await this._renderPage(groups, groups[Math.max(0, pager.from - 1)]?.[0] ?? null);
  }

  /** The list, with this pass of its audit open. */
  async show(): Promise<void> {
    const audit = await Audit.find(String(this.params.get("id")));
    await this._renderPage(Audit.byPasses(await Audit.newestFirst().toArray()), audit, "index");
  }

  /**
   * One audit on its own: markdown in the audit shell, an `.html` submission
   * exactly as the agent wrote it.
   */
  async raw(): Promise<void> {
    const audit = await Audit.find(String(this.params.get("id")));
    let source: string;
    try {
      source = await audit.read();
    } catch (e) {
      if (!(e instanceof FileNotFoundError)) throw e;
      await this.render({ plain: unreadableMessage(audit.toParam()), status: 404 });
      return;
    }
    this.response.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    // An audit is agent-written and served from trailmap's own origin. An
    // `.html` report is a self-contained document whose charts and toggles
    // are scripts, as ringo serves it, so scripts run — but `sandbox` without
    // `allow-same-origin` gives the document an opaque origin, framed or on
    // its own: it reads no cookie or storage of this origin, and a POST it
    // makes carries `Origin: null`: forgery protection refuses it on a page,
    // and LoopbackOnly refuses any write carrying an Origin on the
    // forgery-exempt loopback API (concerns/loopback-only.ts). ringo
    // serves it same-origin to bind its fullscreen key in the frame; this
    // deliberately does not copy that.
    this.response.setHeader("Content-Security-Policy", "sandbox allow-scripts");
    if (audit.isHtml()) {
      await this.render({ html: htmlSafe(source), layout: false });
      return;
    }
    await this.render({
      layout: false,
      locals: { title: audit.title, body: renderMarkdown(stripFrontmatter(source)) },
    });
  }

  /**
   * A markdown audit renders INLINE, through the same escaping renderer the
   * story pages use. An `.html` audit is a self-contained document with its
   * own styles and possibly scripts, so it is never inlined into this origin:
   * it stays in a sandboxed frame on `raw`, and `body` is null.
   */
  private async _renderPage(groups: Audit[][], selected: Audit | null, action?: string): Promise<void> {
    let body = null;
    if (selected !== null && !selected.isHtml()) {
      try {
        body = renderMarkdown(stripFrontmatter(await selected.read()));
      } catch (e) {
        if (!(e instanceof FileNotFoundError)) throw e;
        body = unreadableReport(selected.toParam());
      }
    }
    // `passes` is the open audit's own group, the very array in `groups`.
    const passes = groups.find((group) => group.some((a) => a.id === selected?.id)) ?? [];
    // The side list is paged; with no `page=` it opens on the page holding
    // the open audit, so following a link in it never moves the list.
    const param = this.params.get("page");
    const requested =
      param === undefined || param === null
        ? pageHolding(Math.max(0, groups.indexOf(passes)))
        : requestedPage(param);
    const hrefFor = (page: number) =>
      selected === null || action === undefined ? this.auditsPath({ page }) : this.auditPath(selected, { page });
    const pager = pagerFor(groups.length, requested, hrefFor);
    await this.render({
      ...(action ? { action } : {}),
      locals: { groups: sliceOf(groups, pager), total: groups.length, pager, selected, passes, body },
    });
  }
}
