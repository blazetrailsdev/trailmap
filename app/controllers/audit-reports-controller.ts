import { ArgumentError, include, presence, zone, type TimeZone } from "@blazetrails/activesupport";
import { StringIO } from "@blazetrails/ruby-compat";
import { ApiController } from "./api-controller.ts";
import { IngestToken } from "./concerns/ingest-token.ts";
import { presentParam } from "./concerns/api-params.ts";
import { RecordNotUnique } from "@blazetrails/activerecord";
import { Audit, CONTENT_TYPES } from "../models/audit.ts";

/**
 * `POST /audits` — an audit agent's report, replacing the file trails'
 * `.claude/skills/audit-report/run.sh` wrote: `{slug, repo, body}`, with an
 * optional `format` (`md`, the default, or `html`), `title` and `writtenAt`
 * (now, to the second, when absent). The body is attached as
 * `<slug>-<stamp>.<format>`, and the answer is 201 `{id, url, pass, passes}`,
 * `id` the filename `toParam` gives.
 *
 * A slug names an audit, not one report: posting it again for the same repo
 * adds the next pass of that audit and replaces nothing. `pass` is the stored
 * report's place among them, counted from 1 at the oldest, and `passes` how
 * many the audit now has; `/audits` lists the audit once and opens its latest.
 *
 * A post that names its `writtenAt` and finds a report already stored for the
 * same `(repo, slug, writtenAt)` answers 200 with its id, so the import can be
 * run again; so does a concurrent import that loses the race to the unique
 * index. A post with no `writtenAt` is never such a replay: a report of its
 * `(repo, slug)` already stored in the same second is a 409, found first or
 * through the race. A bad slug, an unknown format, an empty body or a
 * `writtenAt` that is not a time is a 422, as is a missing repo. Loopback only,
 * and it needs the ingest bearer token (IngestToken).
 */

export class AuditReportsController extends ApiController {
  /** The 409 for a post with no writtenAt whose second already holds a pass of its slug. */
  static readonly sameSecond = { error: "a pass of this slug was already stored this second; post again, or give writtenAt" };

  static {
    include(this, IngestToken);
    this.skipBeforeAction(":_requireIngestToken", { only: ["index"] });
  }

  /**
   * `GET /audit-reports` — every audit, newest first, without its body: the
   * list ringo's Audits page shows beside its report cards. `name` is the
   * filename `toParam` gives, the id of `/audits/<name>`. Every pass is a row:
   * `pass` of `passes` places it in its audit, and the latest is the one where
   * the two are equal. A read, so it needs no ingest token.
   */
  async index(): Promise<void> {
    const audits = await Audit.newestFirst().toArray();
    const place = new Map<unknown, { pass: number; passes: number }>();
    for (const group of Audit.byPasses(audits)) {
      group.forEach((a, i) => place.set(a.id, { pass: group.length - i, passes: group.length }));
    }
    await this.render({
      json: audits.map((a) => ({
        name: a.toParam(),
        repo: a.repo,
        slug: a.slug,
        title: a.title,
        format: a.format,
        when: a.written_at.utc().iso8601(),
        pass: place.get(a.id)!.pass,
        passes: place.get(a.id)!.passes,
      })),
    });
  }

  async create(): Promise<void> {
    const body = this.params.get("body") ?? "";
    if (typeof body !== "string" || body === "") {
      await this.render({ json: { error: "body must be a non-empty string" }, status: 422 });
      return;
    }
    const writtenAtParam = presentParam(this.params, "writtenAt");
    let writtenAt;
    try {
      writtenAt =
        writtenAtParam !== undefined ? (zone() as TimeZone).iso8601(writtenAtParam) : (zone() as TimeZone).now().change({ usec: 0 });
    } catch (e) {
      if (!(e instanceof ArgumentError)) throw e;
      await this.render({ json: { error: "writtenAt must be a time" }, status: 422 });
      return;
    }
    const slug = presentParam(this.params, "slug") ?? "";
    const repo = presentParam(this.params, "repo") ?? "";
    // Required here, not on the model: audits imported before #179 carry none.
    if (repo === "") {
      await this.render({ json: { error: "repo must be given" }, status: 422 });
      return;
    }
    const existing = await Audit.findBy({ repo, slug, written_at: writtenAt });
    if (existing !== null) {
      if (writtenAtParam === undefined) {
        await this.render({ json: AuditReportsController.sameSecond, status: 409 });
        return;
      }
      await this.render({ json: await this._stored(existing), status: 200 });
      return;
    }
    // The body's, not `params`': the route's `format: "json"` default outranks it there.
    const format = String(presence(this.request.requestParameters.format) ?? "md");
    const audit = new Audit({
      slug,
      repo,
      format,
      title: presentParam(this.params, "title") ?? null,
      written_at: writtenAt,
    });
    if (!(await audit.isValid())) {
      await this.render({ json: { error: audit.errors.fullMessages.join(", ") }, status: 422 });
      return;
    }
    await audit.setBody({ io: new StringIO(body), filename: audit.toParam(), contentType: CONTENT_TYPES[format] });
    try {
      await audit.saveBang();
    } catch (e) {
      if (!(e instanceof RecordNotUnique)) throw e;
      const winner = await Audit.findBy({ repo, slug, written_at: writtenAt });
      if (winner === null) throw e;
      if (writtenAtParam === undefined) {
        await this.render({ json: AuditReportsController.sameSecond, status: 409 });
        return;
      }
      await this.render({ json: await this._stored(winner), status: 200 });
      return;
    }
    await this.render({ json: await this._stored(audit), status: 201 });
  }

  /** What `create` answers for a stored report: where it is, and which pass of its audit it is. */
  private async _stored(audit: Audit): Promise<{ id: string; url: string; pass: number; passes: number }> {
    const ids = await audit.passes().pluck("id");
    return {
      id: audit.toParam(),
      url: `/audits/${audit.toParam()}`,
      pass: ids.length - ids.indexOf(audit.id),
      passes: ids.length,
    };
  }
}
