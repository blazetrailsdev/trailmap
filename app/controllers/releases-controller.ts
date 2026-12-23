import { htmlSafe } from "@blazetrails/activesupport";
import { ApplicationController } from "./application-controller.ts";
import { ringoFailure } from "../../lib/ringo-failure.ts";
import { Setting } from "../models/setting.ts";
import { isPaneId } from "../../config/fleet.ts";
import { vapid } from "../../config/web-push.ts";
import { hasStatsDatabase } from "../../config/database.ts";
import { PANE_VIEW_MAX_BYTES, PANE_VIEW_MAX_LINES } from "./sessions-controller.ts";
import { deployLogsDir, deployScreen, readDeployLogBytes, readsDeployLogLocally } from "../models/deploy-log.ts";
import {
  failureCause,
  isSuperseded,
  mergeBlockers,
  needsAnotherRun,
  nextVersion,
  NPM_LINK_MS,
  npmPrompt,
  stepLines,
  npmCatalog,
  releasePullRequests,
  releasesFrom,
  runBadge,
  runFacts,
  runnerState,
  runSteps,
  toPublish,
  VERSION_RE,
  type Release,
  type ReleaseRun,
} from "../models/release.ts";
import { bumpPull, followOnGithub, nextRelease, openPull, releasePlan, strayPackages, tagCommit, tagRefusal, type BumpPull } from "../models/release-github.ts";

/** How long ringo has to answer for its release runs or one run's log. */
export const RELEASES_TIMEOUT_MS = 5_000;
/**
 * How often a page showing a running release re-reads its steps. The poll
 * patches them in place; the live terminal polls its own screen.
 */
export const RELEASES_REFRESH_MS = 5_000;
/**
 * How often the page of a run that ended between its merge and its publish
 * asks again. Someone is finishing that release elsewhere (a second PR, a
 * re-run), and an open tab would go on saying it failed.
 */
export const RELEASES_STALLED_MS = 60_000;
/** How recent a failed run of a version has to be for the dialog to warn of it. */
export const RECENT_FAILURE_MS = 24 * 60 * 60_000;

/**
 * When this process first saw a thing in a run's log: an npm link, a step's
 * start. The fallback for a log whose markers carry no times: the run page
 * polls every few seconds, so the first poll to see it dates it.
 */
const firstSeen = new Map<string, number>();

/** When `key` was first seen, now if never; forgets the oldest past a few hundred. */
export function seenAt(key: string, now = Date.now()): number {
  const at = firstSeen.get(key);
  if (at !== undefined) return at;
  if (firstSeen.size >= 500) firstSeen.delete(firstSeen.keys().next().value!);
  firstSeen.set(key, now);
  return now;
}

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
    const { releases, problem, statsProblem, npmNote } = await this._history();
    const { runs, problem: runsProblem } = await this._runs();
    const active = runs.find((run) => run.status === "running") ?? null;
    // The next release, in a line: what main has gained since the last tag, and its CI.
    const next = problem === null ? await nextRelease(releases[0]?.version ?? null) : null;
    // Without npm's history there is no "next" version to propose, and a
    // guess from nothing (`0.1.0-alpha0.1`) is a version already published.
    const startProblem = problem !== null ? "the release history is unreadable, so no version can be proposed" : runsProblem;
    const push = vapid();
    // The newest run of a version npm has is the one that published it; an
    // unpublished one with a release PR is what its PR says (`followOnGithub`).
    const badges = new Map(
      await Promise.all(
        runs.map(async (run) => {
          const newest = runs.find((r) => r.version === run.version) === run;
          const published = releases.some((r) => r.version === run.version) && newest;
          if (!newest || published || run.status === "running" || typeof run.pr !== "number") return [run.id, runBadge(run, published)] as const;
          try {
            const { steps, going } = await followOnGithub(runSteps("", run.status, run.kind), run.version, { sha: null, pr: run.pr, endedAt: Date.parse(run.started) + run.seconds * 1000 });
            return [run.id, runBadge(run, published, steps, going)] as const;
          } catch {
            return [run.id, runBadge(run, published)] as const;
          }
        }),
      ),
    );
    await this.render({
      locals: {
        pushKey: push?.subject == null ? null : push.publicKey,
        releases,
        problem,
        statsProblem,
        npmNote,
        runs,
        badges,
        runsProblem,
        startProblem,
        active,
        next,
        last: releases[0]?.version ?? null,
        proposed: problem === null ? nextVersion(releases[0]?.version ?? null) : "",
      },
    });
  }

  /** The fragment the "New release" dialog loads: what would ship, `main`'s CI, and why Start is refused. */
  async plan(): Promise<void> {
    this.noStore();
    const [{ releases, problem, npmNote, unread, staleSince }, { runs }] = await Promise.all([this._history(), this._runs()]);
    const asked = String(this.params.get("version") ?? "").trim();
    const version = VERSION_RE.test(asked) ? asked : problem === null ? nextVersion(releases[0]?.version ?? null) : null;
    const plan = await releasePlan(releases[0]?.version ?? null, new Set([...releases.flatMap((release) => release.packages), ...unread]), version);
    const active = runs.find((run) => run.status === "running");
    const ci = plan.ci.value;
    const onNpm = version !== null && releases.some((release) => release.version === version);
    const blocked =
      active !== undefined
        ? `v${active.version} is already in progress.`
        : ci !== null && ci.redStreak > 0
          ? "main is red: a release cut from it would fail its own checks. Start once main is green."
          : onNpm
            ? `v${version} is already on npm.`
            : plan.tagged.value === true
              ? `v${version} is already a tag on trails.`
              : "";
    // ringo lists runs newest first: the newest of this version, if it failed lately.
    const failedRun = runs.find((run) => run.version === version);
    let failure: { run: ReleaseRun; step: string | null; cause: string | null } | null = null;
    if (failedRun !== undefined && failedRun.status !== "running" && failedRun.status !== "success" && Date.now() - Date.parse(failedRun.started) < RECENT_FAILURE_MS) {
      const read = await this._readLog(failedRun);
      const steps = "problem" in read ? [] : runSteps(new TextDecoder().decode(read.bytes), failedRun.status, failedRun.kind);
      const step = steps.filter((s) => s.state === "failed").at(-1);
      failure = { run: failedRun, step: step?.label ?? null, cause: failureCause(steps, failedRun.error ?? null) ?? failedRun.error ?? null };
    }
    const untrusted = await this._untrusted(runs[0]);
    await this.render({
      layout: false,
      locals: {
        plan,
        untrusted,
        taken: onNpm ? "already on npm" : plan.tagged.value === true ? "already a tag" : null,
        npmProblem: problem,
        staleSince,
        blocked,
        npmNote,
        version,
        failure,
        // "main" is busy most of the time: running says nothing until the last finished run is named.
        mainRunning: ci?.state === "running",
        lastAt: ci?.last ? Date.parse(ci.last.at) : 0,
        serverNow: Date.now(),
        ciRead: ci !== null,
        last: releases[0]?.version ?? null,
        addedProblem: problem ?? plan.added.problem,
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
    const { runs, problem: runsProblem, status: runsStatus } = await this._runs();
    // `?run=` names one run of the version (a retry, a tag run); without it, its newest.
    const named = String(this.params.get("run") ?? "");
    const ofVersion = runs.filter((r) => r.version === version);
    const run = ofVersion.find((r) => r.id === named) ?? ofVersion[0] ?? null;
    // The pane goes into the relay's URL: only a tmux pane id is one.
    if (run !== null && !(run.pane?.startsWith("%") && isPaneId(run.pane.slice(1)))) run.pane = undefined;
    // A run that succeeded published this version, which a cached npm read
    // from before it lacks; npmCatalog re-reads only in that case.
    const { releases, problem } = await this._history(run?.status === "success" ? run.version : undefined);
    const release: Release | null = releases.find((r) => r.version === version) ?? null;
    if (release === null && run === null && problem === null) {
      // ringo answered and has no such run, or has no runner at all: no such
      // release. A ringo that could not be asked may well have it (every
      // in-flight run is a version npm lacks), so that is ringo's failure,
      // answered with its status, and releases.js's poll keeps asking.
      const known = runsProblem === null || runsStatus === 404 || runsStatus === 503;
      const why = runsProblem === null ? "" : ` (release runs unavailable: ${runsProblem})`;
      await this.render(known ? { plain: `No such release${why}`, status: 404 } : { plain: runsProblem!, status: runsStatus });
      return;
    }
    let log = "";
    let logProblem: string | null = null;
    if (run !== null) {
      const read = await this._readLog(run);
      if ("problem" in read) logProblem = read.problem;
      else log = new TextDecoder().decode(read.bytes);
    }
    // An unread log is not a log of pending steps: draw none, and the run
    // page's poll treats this answer as no news (releases.js).
    let steps = run === null || logProblem !== null ? [] : runSteps(log, run.status, run.kind);
    const facts = runFacts(log);
    const pr = facts.pr ?? (typeof run?.pr === "number" ? run.pr : null);
    // ringo has stopped watching: what became of the merge, the tag and the
    // publish is GitHub's to say. The stats database's sha is this run's only
    // if it is this run's PR that merged.
    // Only for the version's newest run (a retry or a tag run supersedes the
    // ones before it, and can share their PR): what followed is that run's.
    let githubProblem: string | null = null;
    let going = false;
    let endedAt: number | null = null;
    let head: string | undefined;
    const newest = run !== null && run === ofVersion[0];
    let sha = facts.sha ?? (pr !== null && pr === release?.pr ? release.sha : null);
    if (newest && run.status !== "running") {
      try {
        const followed = await followOnGithub(steps, version, {
          sha,
          pr,
          endedAt: Date.parse(run.started) + run.seconds * 1000,
          worked: facts.agents.length > 0,
        });
        ({ steps, going, endedAt, head } = followed);
        sha ??= followed.sha ?? null;
      } catch (error) {
        githubProblem = (error as Error).message;
      }
    }
    const published = release !== null && newest;
    const running = run !== null && (run.status === "running" || going);
    // GitHub not answering is no news, not an ended run: keep asking.
    const unknown = githubProblem !== null && !published;
    const done = (...keys: string[]): boolean => steps.some((step) => keys.includes(step.key) && step.state === "ok");
    const publish = steps.find((step) => step.key === "release");
    // Only the step running now can be waiting on a login: a URL an earlier
    // step printed was answered, or that step would not have ended.
    const waiting = run?.status === "running" ? steps.find((step) => step.state === "running") : undefined;
    const badge = run === null ? null : runBadge(run, published, steps, going, newest);
    const prompt = waiting ? npmPrompt(stepLines(log, waiting.key)) : null;
    // A log without times leaves only when this process first saw each, never earlier than that.
    const seen = prompt === null ? null : (prompt.issuedAt ?? seenAt(`${run!.id} ${prompt.link}`));
    // The runner and the PR are told apart: a runner that exited leaves an open
    // PR's merge to the operator, and its error stands only until the PR's
    // head moves past the rc it names.
    const runner = run === null ? null : runnerState(run, steps);
    const stopped = newest && run.status !== "running";
    const prOpen = head !== undefined;
    // The tag says what was released, wherever the release was finished: the
    // stats database's sha is the release PR's merge, which a second PR moves
    // past. Undefined when GitHub could not say, which is not "no tag".
    const tagSha = release !== null || stopped ? await tagCommit(version).catch(() => undefined) : undefined;
    const tagStep = steps.find((step) => step.key === "release-tag" || step.key === "tag");
    const untagged = stopped && release === null && tagSha === null && tagStep?.state === "failed";
    // Undefined when it could not be read: the hand tag is not offered on a commit that may have been refused.
    const refusal = untagged ? (strayPackages(facts.error ?? run.error ?? "") ?? (sha === null ? null : await tagRefusal(sha).catch(() => undefined))) : null;
    // trailmap's bump PR is the rc's smoke test until the merge, and has to move to the release after the publish.
    // While ringo waits for the merge, its log is of the head it last watched: GitHub has the one there now.
    const waits = newest && run.status === "running" && steps.some((step) => step.key === "merge" && step.state === "running");
    const live = waits && pr !== null ? await openPull(pr).catch(() => undefined) : undefined;
    const merging = prOpen || (waits && live !== null);
    let bump: BumpPull | null | undefined;
    if (merging || (newest && release !== null)) bump = await bumpPull(version).catch(() => undefined);
    const blockers = merging ? mergeBlockers(
      live ? steps.map((step) => (step.key === "checks" ? { ...step, state: live.state, note: live.red ? "red" : step.note } : step)) : steps,
      bump,
      head ?? live?.head ?? null,
    ) : null;
    // ringo resumes a run whose release PR is still open: GitHub says so (`head`), or could not be asked.
    const resume = newest && run.resumable === true && run.status !== "running" && !done("merge") && (prOpen || githubProblem !== null);
    // Without a resume, a run that stopped short of what its PR needs has one way on: the version again.
    const again = stopped && prOpen && !resume && run.kind !== "tag" && needsAnotherRun(steps, bump, head ?? null, facts.agents.length > 0);
    const stalled = stopped && !running && release === null && (done("merge") || run.kind === "tag") && !done("release") && Date.now() - Date.parse(run.started) < RECENT_FAILURE_MS;
    await this.render({
      locals: {
        version,
        release,
        problem,
        runsProblem,
        run,
        badge,
        cause: badge?.status === "failed" ? failureCause(steps, facts.error ?? run?.error ?? null) : null,
        runner,
        prOpen,
        blockers,
        bump: bump ?? null,
        again,
        stalePin: published && !running && bump != null && bump.rc !== null,
        handTag: untagged && refusal === null,
        refusal: refusal ?? null,
        tagUnread: tagStep?.state === "failed" && stopped && release === null && (tagSha === undefined || refusal === undefined),
        mergeSha: sha,
        releaseSha: tagSha ?? release?.sha ?? null,
        newer: run === null || newest ? null : ofVersion[0]!,
        // Between Start and ringo's first marker no step says anything; a log not there yet is the same moment.
        starting: run?.status === "running" && steps.every((step) => step.state === "pending") && (logProblem === null || run.seconds < 60),
        unpublished: prompt === null || prompt.approved ? [] : toPublish(log),
        superseded: run?.error !== undefined && isSuperseded(run.error, head ?? null),
        // One way on at a time: while the PR is open it is Resume or `again`, which says what it force-pushes.
        retry: badge?.status === "failed" && newest && !prOpen && !resume && run?.kind !== "tag" && release === null && (tagSha === null || (tagSha === undefined && !done("merge"))),
        resume,
        worktree: facts.worktree,
        rc: facts.rc,
        rcRun: facts.rcRun,
        pr,
        seconds: run === null ? 0 : going || endedAt !== null ? Math.max(run.seconds, Math.round(((endedAt ?? Date.now()) - Date.parse(run.started)) / 1000)) : run.seconds,
        agents: facts.agents,
        consumer: facts.consumer,
        // Each is linked once it exists, and said to be still to come until then.
        tagged: release !== null || typeof tagSha === "string" || done("release-tag", "tag"),
        publishUrl: publish?.url ?? null,
        publishing: release !== null || (publish !== undefined && publish.state !== "pending"),
        // Whether anything that could say so was read.
        followed: logProblem === null && githubProblem === null && newest,
        githubProblem,
        liveStatus: logProblem !== null || unknown ? null : running ? "running" : (run?.status ?? null),
        steps,
        prompt,
        linkSeen: seen,
        linkUntil: prompt?.issuedAt == null ? null : prompt.issuedAt + NPM_LINK_MS,
        linkIssued: prompt?.issuedAt == null ? null : new Date(prompt.issuedAt).toISOString(),
        current:
          waiting === undefined
            ? null
            : { label: waiting.label, since: waiting.startedAt ?? seenAt(`${run!.id} ${waiting.key}`), timed: waiting.startedAt !== undefined },
        serverNow: Date.now(),
        logProblem,
        refreshMs: running || unknown ? RELEASES_REFRESH_MS : stalled ? RELEASES_STALLED_MS : null,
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
  private async _history(wanted?: string): Promise<{
    releases: Release[];
    problem: string | null;
    statsProblem: string | null;
    npmNote: string | null;
    /** When npm could not be read now, the time of the cached read used instead. */
    staleSince: string | null;
    /** Packages npm did not give, so no release here lists them. */
    unread: string[];
  }> {
    const [catalog, prs] = await Promise.allSettled([npmCatalog(wanted), releasePullRequests()]);
    const statsProblem = !hasStatsDatabase()
      ? "STATS_DB is not set"
      : prs.status === "rejected"
        ? `the stats database is unreadable: ${(prs.reason as Error).message}`
        : null;
    if (catalog.status === "rejected") {
      return { releases: [], problem: `npm is unreadable: ${(catalog.reason as Error).message}`, statsProblem, npmNote: null, unread: [], staleSince: null };
    }
    const { unread, staleSince } = catalog.value;
    const notes = [
      staleSince === null ? null : `npm is unreadable now; this is its read of ${staleSince.slice(0, 16).replace("T", " ")} UTC`,
      unread.length === 0 ? null : `npm did not give ${unread.join(", ")}, so the package counts leave them out`,
    ].filter((note) => note !== null);
    return {
      releases: releasesFrom(catalog.value, prs.status === "fulfilled" ? prs.value : new Map()),
      problem: null,
      statsProblem,
      npmNote: notes.length === 0 ? null : notes.join("; "),
      unread,
      staleSince,
    };
  }

  /**
   * ringo's release runs, or why there are none, with the status a relay of
   * them answers: 503 unconfigured, ringo's own failure statuses
   * (`ringoFailure`) unreachable or slow, 502 for an answer that is not one.
   */
  private async _runs(): Promise<{ runs: ReleaseRun[]; problem: string | null; status: number }> {
    const base = await Setting.ringoBase();
    if (base === null) return { runs: [], problem: "no ringo origin is configured", status: 503 };
    let response: Response;
    try {
      response = await fetch(`${base}/api/releases`, { signal: AbortSignal.timeout(RELEASES_TIMEOUT_MS) });
    } catch (error) {
      const failure = ringoFailure(error, RELEASES_TIMEOUT_MS);
      return { runs: [], problem: failure.plain, status: failure.status };
    }
    // ringo without the release runner answers its dashboard's 404.
    if (response.status === 404) return { runs: [], problem: "ringo has no release runner yet", status: 404 };
    if (!response.ok) return { runs: [], problem: `ringo answered ${response.status}`, status: 502 };
    try {
      return { runs: ((await response.json()) as ReleaseRun[]).map(withPrNumber), problem: null, status: 200 };
    } catch {
      return { runs: [], problem: "ringo answered, but not with its release runs as JSON", status: 502 };
    }
  }

  /**
   * The run `id` names, or `null` once a refusal is rendered: 404 for an id
   * ringo does not list, and ringo's own failure when it could not be asked,
   * as `DeploysController` answers one.
   */
  private async _runFor(id: string): Promise<ReleaseRun | null> {
    if (id === "") {
      await this.render({ plain: "unknown release run", status: 404 });
      return null;
    }
    const { runs, problem, status } = await this._runs();
    if (problem !== null) {
      await this.render({ plain: problem, status });
      return null;
    }
    const run = runs.find((r) => r.id === id);
    if (run === undefined) {
      await this.render({ plain: "unknown release run", status: 404 });
      return null;
    }
    return run;
  }

  /**
   * The packages whose Trusted Publisher bootstrap-packages.sh had not
   * confirmed, as the newest run's Pre-flight printed them: the confirmations
   * live on ringo, so its own dry run is the only one that can say. Null when
   * no run says.
   */
  private async _untrusted(run: ReleaseRun | undefined): Promise<{ names: string[]; run: ReleaseRun } | null> {
    if (run === undefined) return null;
    const read = await this._readLog(run);
    if ("problem" in read) return null;
    const log = new TextDecoder().decode(read.bytes);
    const steps = runSteps(log, run.status, run.kind);
    // A Pre-flight that failed or is still probing says nothing either way.
    if (steps.find((step) => step.key === "bootstrap-dry-run")?.state !== "ok") return null;
    // That run's Bootstrap checked the Trusted Publishers Pre-flight listed.
    if (steps.find((step) => step.key === "bootstrap")?.state === "ok") return { names: [], run };
    const named = stepLines(log, "bootstrap-dry-run")
      .map((line) => /^Trusted Publisher not yet confirmed for: (.+)$/.exec(line.trim()))
      .find((match) => match !== null);
    return { names: named ? named[1]!.split(/\s+/).map((name) => name.replace(/^@blazetrails\//, "")) : [], run };
  }

  /**
   * The run's log bytes, or why there are none. A capture that is not there
   * comes back from ringo, and from `readDeployLogBytes`, as a 200 whose text
   * is ringo's `(pane log unreadable: …)`: that is a problem here, not a log,
   * or the timeline would draw it as a run with every step pending. A local
   * miss falls back to asking ringo, which may still have the file.
   */
  private async _readLog(run: ReleaseRun): Promise<{ bytes: Uint8Array } | { problem: string; status: number }> {
    if (deployLogsDir() !== "" && run.logFile && readsDeployLogLocally(run.logFile)) {
      const bytes = await readDeployLogBytes(run.logFile);
      if (!isUnreadableNotice(bytes)) return { bytes };
    }
    const relayed = await this._relayLog(run);
    if ("bytes" in relayed && isUnreadableNotice(relayed.bytes)) {
      return { problem: new TextDecoder().decode(relayed.bytes).trim(), status: 404 };
    }
    return relayed;
  }

  private async _relayLog(run: ReleaseRun): Promise<{ bytes: Uint8Array } | { problem: string; status: number }> {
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

/**
 * The run with `pr` as the PR's number: ringo sends the PR's URL. A `pr` that
 * names no trails PR is left off.
 */
export function withPrNumber(run: ReleaseRun): ReleaseRun {
  const { pr, ...rest } = run;
  if (typeof pr === "number") return run;
  const m = /^https:\/\/github\.com\/blazetrailsdev\/trails\/pull\/(\d+)$/.exec(pr ?? "");
  return m ? { ...rest, pr: Number(m[1]) } : rest;
}

const UNREADABLE = new TextEncoder().encode("(pane log unreadable:");

/** Whether `bytes` is ringo's notice that a capture is missing, rather than a capture. */
function isUnreadableNotice(bytes: Uint8Array): boolean {
  return bytes.length >= UNREADABLE.length && UNREADABLE.every((byte, i) => bytes[i] === byte);
}
