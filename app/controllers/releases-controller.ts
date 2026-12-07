import { htmlSafe } from "@blazetrails/activesupport";
import { ApplicationController } from "./application-controller.ts";
import { ringoFailure } from "../../lib/ringo-failure.ts";
import { Setting } from "../models/setting.ts";
import { PANE_VIEW_MAX_BYTES, PANE_VIEW_MAX_LINES } from "./sessions-controller.ts";
import { deployLogsDir, deployScreen, readDeployLogBytes, readsDeployLogLocally } from "../models/deploy-log.ts";
import {
  loginLinks,
  nextVersion,
  npmCatalog,
  releasePullRequests,
  releasesFrom,
  runSteps,
  VERSION_RE,
  type Release,
  type ReleaseRun,
} from "../models/release.ts";

/** How long ringo has to answer for its release runs or one run's log. */
export const RELEASES_TIMEOUT_MS = 5_000;
/** How often a page showing a running release re-reads itself. */
export const RELEASES_REFRESH_MS = 3_000;

/**
 * `/releases` and `/releases/:version`: every trails release, and one
 * release's run.
 *
 * The history is npm's (`npmCatalog`), with each release's PR and sha from the
 * stats database where it has them. A run is ringo's: "New release" posts
 * ringo's `release/start` through the fleet control relay, ringo opens a tmux
 * window and runs the release in it, as it runs a deploy, and keeps the run in
 * `/api/releases`. The run page reads that window's pane log the way
 * `/deploys` does: from ringo's pane-log directory when it is mounted, else
 * relayed from ringo, and only ever the file ringo's row names.
 */
export class ReleasesController extends ApplicationController {
  async index(): Promise<void> {
    this.noStore();
    const { releases, problem, statsProblem } = await this._history();
    const { runs, problem: runsProblem } = await this._runs();
    const active = runs.find((run) => run.status === "running") ?? null;
    await this.render({
      locals: {
        releases,
        problem,
        statsProblem,
        runs,
        runsProblem,
        active,
        proposed: nextVersion(releases[0]?.version ?? null),
      },
    });
  }

  async show(): Promise<void> {
    this.noStore();
    const version = String(this.params.get("version") ?? "");
    if (!VERSION_RE.test(version)) {
      await this.render({ plain: "Not a release version", status: 404 });
      return;
    }
    const { releases, problem } = await this._history();
    const release: Release | null = releases.find((r) => r.version === version) ?? null;
    const { runs, problem: runsProblem } = await this._runs();
    const run = runs.find((r) => r.version === version) ?? null;
    if (release === null && run === null && problem === null && runsProblem === null) {
      await this.render({ plain: "No such release", status: 404 });
      return;
    }
    let log = "";
    let logProblem: string | null = null;
    if (run !== null) {
      const read = await this._readLog(run);
      if ("problem" in read) logProblem = read.problem;
      else log = new TextDecoder().decode(read.bytes);
    }
    await this.render({
      locals: {
        version,
        release,
        problem,
        runsProblem,
        run,
        steps: run === null ? [] : runSteps(log, run.status),
        links: run?.status === "running" ? loginLinks(log) : [],
        logProblem,
        refreshMs: run?.status === "running" ? RELEASES_REFRESH_MS : null,
      },
    });
  }

  /** One run's log as plain text: the capture verbatim. */
  async log(): Promise<void> {
    this.noStore();
    const run = await this._runFor(String(this.params.get("id") ?? ""));
    if (run === null) return;
    const read = await this._readLog(run);
    if ("problem" in read) await this.render({ plain: read.problem, status: read.status });
    else await this.render({ plain: new TextDecoder().decode(read.bytes), status: 200 });
  }

  /** One run's log through ringo's terminal emulator, as `/deploys/screen` draws a deploy's. */
  async screen(): Promise<void> {
    this.noStore();
    const run = await this._runFor(String(this.params.get("id") ?? ""));
    if (run === null) return;
    const read = await this._readLog(run);
    if ("problem" in read) {
      await this.render({ plain: read.problem, status: read.status });
      return;
    }
    const screen = await deployScreen(read.bytes, PANE_VIEW_MAX_BYTES, PANE_VIEW_MAX_LINES);
    if ("problem" in screen) {
      await this.render({ plain: screen.problem, status: 500 });
      return;
    }
    await this.render({ html: htmlSafe(screen.html), status: 200 });
  }

  /**
   * npm's releases, with the stats database's PRs and shas. npm is the
   * history; the stats database only annotates it, so a failure there costs
   * the PR and sha columns and says why, never the history.
   */
  private async _history(): Promise<{ releases: Release[]; problem: string | null; statsProblem: string | null }> {
    const [catalog, prs] = await Promise.allSettled([npmCatalog(), releasePullRequests()]);
    const statsProblem = prs.status === "rejected" ? `the stats database is unreadable: ${(prs.reason as Error).message}` : null;
    if (catalog.status === "rejected") {
      return { releases: [], problem: `npm is unreadable: ${(catalog.reason as Error).message}`, statsProblem };
    }
    return { releases: releasesFrom(catalog.value, prs.status === "fulfilled" ? prs.value : new Map()), problem: null, statsProblem };
  }

  private async _runs(): Promise<{ runs: ReleaseRun[]; problem: string | null }> {
    const base = await Setting.ringoBase();
    if (base === null) return { runs: [], problem: "no ringo origin is configured" };
    let response: Response;
    try {
      response = await fetch(`${base}/api/releases`, { signal: AbortSignal.timeout(RELEASES_TIMEOUT_MS) });
    } catch (error) {
      return { runs: [], problem: ringoFailure(error, RELEASES_TIMEOUT_MS).plain };
    }
    // ringo without the release runner answers its dashboard's 404.
    if (response.status === 404) return { runs: [], problem: "ringo has no release runner yet" };
    if (!response.ok) return { runs: [], problem: `ringo answered ${response.status}` };
    try {
      return { runs: (await response.json()) as ReleaseRun[], problem: null };
    } catch {
      return { runs: [], problem: "ringo answered, but not with its release runs as JSON" };
    }
  }

  /** The run `id` names, or `null` once a 404 is rendered. */
  private async _runFor(id: string): Promise<ReleaseRun | null> {
    const run = id === "" ? undefined : (await this._runs()).runs.find((r) => r.id === id);
    if (run === undefined) {
      await this.render({ plain: "unknown release run", status: 404 });
      return null;
    }
    return run;
  }

  private async _readLog(run: ReleaseRun): Promise<{ bytes: Uint8Array } | { problem: string; status: number }> {
    if (deployLogsDir() !== "" && run.logFile && readsDeployLogLocally(run.logFile)) {
      return { bytes: await readDeployLogBytes(run.logFile) };
    }
    const base = await Setting.ringoBase();
    if (base === null) return { problem: "no ringo origin is configured", status: 503 };
    try {
      const response = await fetch(`${base}/releases/output?id=${encodeURIComponent(run.id)}`, {
        signal: AbortSignal.timeout(RELEASES_TIMEOUT_MS),
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!response.ok) return { problem: `ringo answered ${response.status}`, status: response.status };
      return { bytes };
    } catch (error) {
      const failure = ringoFailure(error, RELEASES_TIMEOUT_MS);
      return { problem: failure.plain, status: failure.status };
    }
  }
}
