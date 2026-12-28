import { ApiController } from "./api-controller.ts";
import { integerParam, presentParam } from "./concerns/api-params.ts";
import { getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Story } from "../models/story.ts";
import { readDocument } from "../models/concerns/document.ts";
import { VerbExit } from "../models/verb-exit.ts";
import { isTasksSyncEnabled, isTasksCliCrash, isTasksCliFailure, runTasksCli, tasksCliError, tasksCliMissing } from "../models/tasks-cli.ts";
import { tasksContentDir } from "../../config/tasks-content.ts";
import { listFilteredIn, storiesTouchingIn, summarizeBundle } from "../models/concerns/ranking.ts";
import { serializeStories, type SerializedStory, type StoryJsonContext } from "../serializers/story-json.ts";

/** `next-bundle`'s default budget, matching the CLI's `--max-loc` default. */
const DEFAULT_MAX_LOC = 250;

/**
 * The read verbs — `ready`, `next-bundle`, `list` (index), `show`, `touching`
 * — served as JSON.
 *
 * One listener, two audiences, per the RFC: the pages answer HTML on the
 * public hostname behind SSO, and the API answers JSON on loopback only. The
 * format is the ROUTE's (`defaults({ format: "json" })` in config/routes.ts),
 * as a Rails API scope fixes it, so every action renders JSON whatever the
 * client's `Accept` says — ringo's Go client sends none.
 *
 * `_requireLoopback` (LoopbackOnly) runs first, so a proxied request is a 404:
 * the API must not be reachable from the public hostname, and a 404 (rather
 * than a 403) declines to confirm it exists.
 *
 * Responses are `readmodel.ts`'s shapes verbatim — see story-json.ts. The two
 * consumers being replaced (the CLI's `--json` and webhook/tasksdb.go) parse
 * these today, so the shapes are a contract, not a choice.
 */
export class StoriesController extends ApiController {
  /** `tasks list [--status S] [--rfc R] [--cluster C]` */
  async index(): Promise<void> {
    const filters = {
      rfc: presentParam(this.params, "rfc"),
      status: presentParam(this.params, "status"),
      cluster: presentParam(this.params, "cluster"),
    };
    if (Object.values(filters).every((filter) => !filter)) {
      await this._renderKept("stories.json", async () => {
        const index = await Story.rankingRows();
        await this._renderStories(listFilteredIn(index), index);
      });
      return;
    }
    const index = await Story.rankingRows();
    await this._renderStories(listFilteredIn(index, filters), index);
  }

  /** `tasks ready [--rfc R]` — the ready queue, in ready-queue order. */
  async ready(): Promise<void> {
    const { stories, index } = await Story.readyQueue({ rfc: presentParam(this.params, "rfc") });
    await this._renderStories(stories, index);
  }

  /**
   * `tasks next-bundle [--max-loc N] [--cluster C] [--rfc R]`.
   *
   * The OBJECT shape is a contract with btwhooks, which unmarshals it into
   * `bundleResult` (spawnloop.go). Emitting a bare array made every spawn
   * attempt fail with "cannot unmarshal array into Go value of type
   * webhook.bundleResult" — the loop stayed enabled, tried, and silently never
   * spawned. Keep the CLI's keys exactly.
   */
  async nextBundle(): Promise<void> {
    const maxLoc = integerParam(this.params, "max-loc") ?? DEFAULT_MAX_LOC;
    const { stories: rows, index, emptyReason } = await Story.bundle({
      maxLoc,
      cluster: presentParam(this.params, "cluster"),
      rfc: presentParam(this.params, "rfc"),
    });
    const summary = summarizeBundle(rows, maxLoc);
    const stories = serializeStories(rows, index);
    await this.render({ json: {
      stories,
      bundle_total_loc: summary.total,
      max_loc: maxLoc,
      lead_exceeds_budget: summary.leadExceedsBudget,
      empty_reason: emptyReason,
    } });
  }

  /**
   * `tasks show <id>` — one story, or 404.
   *
   * Found in the snapshot rather than by its own `findBy`, exactly as the CLI
   * does (`index.stories.find`): the story still has to be serialized, and the
   * serialization needs the snapshot anyway. The snapshot is plucked rows, so
   * no record is built for the stories it does not return.
   */
  async show(): Promise<void> {
    const id = presentParam(this.params, "id") ?? "";
    const index = await Story.rankingRows();
    const story = index.stories.find((s) => s.id === id);
    if (!story) {
      await this.render({ json: { error: `story "${id}" not found` }, status: 404 });
      return;
    }
    await this._renderStories([story], index);
  }

  /**
   * The story's markdown, frontmatter removed — what ringo's spawn prompts
   * embed from `TASKS_DIR/<file_path>` (btwhooks `webhook/spawnloop.go:1836`).
   * A read failure is `error`, as on the story page.
   */
  async body(): Promise<void> {
    const id = presentParam(this.params, "id") ?? "";
    const story = await Story.findBy({ id });
    if (!story) {
      await this.render({ json: { error: `story "${id}" not found` }, status: 404 });
      return;
    }
    await this.render({ json: await readDocument(story.file_path ?? null) });
  }

  /**
   * `tasks new <rfc> <id> --title T [--status S] [--priority N]
   * [--body-file F] [--allow-empty]`, run as the CLI under the checkout lock,
   * so its refusals, validation, push and ingest are the CLI's own. Answers
   * like the mutation verbs, `error` being the CLI's stderr verbatim:
   * 422/409 for a refusal, 502 for a story committed but not pushed (the CLI
   * exits 0 then, and the scratch worktree holding the commit is removed),
   * 500 for a CLI that crashed or timed out, 503 when it cannot run at all.
   * Behind `TRAILMAP_TASKS_SYNC`, like the sync: the switch hands authoring
   * over from ringo too, and is only turned on once the host can push.
   */
  async create(): Promise<void> {
    if (!isTasksSyncEnabled()) {
      await this.render({ json: { ok: false, error: "authoring is off (TRAILMAP_TASKS_SYNC)", exit_code: null }, status: 404 });
      return;
    }
    const rfc = presentParam(this.params, "rfc");
    const id = presentParam(this.params, "id");
    if (!rfc || !id) return this._refuse("new requires an rfc and an id");
    const args = ["new", rfc, id];
    for (const flag of ["title", "status", "priority"]) {
      const value = presentParam(this.params, flag);
      if (value !== undefined) args.push(`--${flag}`, value);
    }
    // The CLI's parseArgs reads any `--…` argument as a flag, so a title of
    // `--dry-run` would make a dry run that exits 0 and files nothing.
    const flagLike = args.slice(1).filter((arg, i) => arg.startsWith("--") && !(i >= 2 && i % 2 === 0));
    if (flagLike.length) return this._refuse(`new refuses a value starting with "--": ${flagLike.join(", ")}`);
    const allowEmpty = this.params.get("allow_empty");
    if (allowEmpty === true || allowEmpty === "true" || allowEmpty === "1") args.push("--allow-empty");

    const missing = await tasksCliMissing(tasksContentDir());
    if (missing !== null) {
      await this.render({ json: { ok: false, error: `the tasks CLI cannot run: ${missing}`, exit_code: null }, status: 503 });
      return;
    }

    const body = this.params.get("body");
    const fs = getFs();
    const bodyFile =
      typeof body === "string" && body !== ""
        ? getPath().join(getOs().tmpdir!(), `trailmap-story-${Date.now()}-${Math.random().toString(36).slice(2)}.md`)
        : null;
    if (bodyFile !== null) {
      await fs.writeFile!(bodyFile, body as string);
      args.push("--body-file", bodyFile);
    }
    try {
      const run = await runTasksCli(args);
      const ok = !isTasksCliFailure(run);
      const status = ok ? 200 : isTasksCliCrash(run) ? 500 : run.exitCode === 0 ? 502 : run.exitCode === 1 ? 422 : 409;
      await this.render({ json: { ok, error: tasksCliError(run), exit_code: run.exitCode }, status });
    } catch (error) {
      if (!(error instanceof VerbExit)) throw error;
      await this.render({ json: { ok: false, error: error.message, exit_code: error.code }, status: 503 });
    } finally {
      if (bodyFile !== null) await fs.rm!(bodyFile, { force: true });
    }
  }

  private async _refuse(message: string): Promise<void> {
    await this.render({ json: { ok: false, error: message, exit_code: 1 }, status: 400 });
  }

  /**
   * `tasks touching <path> [--all]`.
   *
   * A missing `path` is refused, matching the CLI's `if (!pos[0]) return
   * usage()`. It cannot be allowed to default to the empty string: the
   * substring tier is `p.includes(query)`, which every path satisfies, so the
   * whole open backlog would come back dressed as a search result.
   */
  async touching(): Promise<void> {
    const path = presentParam(this.params, "path");
    if (path === undefined) {
      await this.render({ json: { error: "touching requires a path" }, status: 400 });
      return;
    }
    const index = await Story.rankingRows();
    const rows = storiesTouchingIn(index, path, { all: presentParam(this.params, "all") !== undefined });
    await this._renderStories(rows, index);
  }

  /**
   * `show` renders the bare object the CLI's `show` prints; every other verb
   * renders the array its `--json` prints.
   */
  private async _renderStories(rows: SerializedStory[], index: StoryJsonContext): Promise<void> {
    const stories = serializeStories(rows, index);
    await this.render({ json: this.actionName === "show" ? stories[0] : stories });
  }
}
