/**
 * The tasks CLI (`<TASKS_DIR>/bin/tasks`), run by trailmap against its own
 * checkout. Every run holds the checkout lock, so a CLI commit never
 * interleaves with `rfc-status`'s or with another run's.
 *
 * Arguments reach the CLI as an argv array, never through a shell. Each run is
 * bounded by `timeout(1)`, which signals the CLI's whole process group, so a
 * hung `git fetch` or `push` cannot hold the lock forever. The bounds are
 * ringo's (btwhooks `tasksingest.go`, `spawnloop.go` `runTasksCLIFor`).
 */
import { Open3, env, getFs } from "@blazetrails/ruby-compat";
import { tasksContentDir } from "../../config/tasks-content.ts";
import { withCheckoutLock } from "./checkout-lock.ts";

export const TASKS_CLI_TIMEOUT_SECONDS: Record<string, number> = { ingest: 120, export: 300, new: 300 };
/**
 * How long a sync waits on an `index.lock` that some other git left or holds.
 * Agents run git in the same checkout without the checkout lock, and theirs
 * last well under a second. Two verbs waiting it out still end inside
 * `solidQueue.shutdownTimeout` (config/environments/production.ts).
 */
export const INDEX_LOCK_WAIT_SECONDS = 30;
const INDEX_LOCK_POLL_MS = 250;
/** git's error for a held `index.lock`; `rebase --autostash` on a dirty tree says only the second. */
const MET_INDEX_LOCK = /index\.lock|Cannot autostash/;
/** `timeout(1)`'s exit when it signalled the command, and when it had to KILL it. */
const TIMED_OUT_EXITS = new Set([124, 137]);
/** `pushMain`'s warning (tasks `src/export.ts`): committed but not pushed, and the CLI still exits 0. */
const UNPUSHED = /could not push/;
/**
 * `syncMain`'s warning (tasks `src/ingest.ts`): an `ingest` that could not
 * pull first read a stale checkout, and exits 0. A failure for `ingest` only:
 * `new` ingests after it has pushed, so there the story is already on origin.
 */
const UNSYNCED = /could not sync main/;

export interface TasksCliRun {
  /** The CLI verb that ran (`args[0]`). */
  verb: string;
  /** null when the CLI was killed by a signal. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** `TRAILMAP_TASKS_SYNC=1` hands the hourly ingest/export over from ringo. */
export function isTasksSyncEnabled(): boolean {
  return env.TRAILMAP_TASKS_SYNC === "1";
}

export function tasksCliPath(dir: string): string {
  return `${dir}/bin/tasks`;
}

/** Why the CLI cannot run from `dir`, or null when it can. */
export async function tasksCliMissing(dir: string | null): Promise<string | null> {
  if (dir === null) return "TASKS_DIR names no tasks checkout";
  const fs = getFs();
  const bins = ["esbuild", "tsx", "markdownlint-cli2", "lint-staged"].map((bin) => `${dir}/node_modules/.bin/${bin}`);
  for (const needed of [tasksCliPath(dir), ...bins]) {
    if (!(await fs.exists(needed))) return `${needed} is missing; run \`pnpm install\` in ${dir}`;
  }
  return null;
}

/**
 * Why trailmap cannot push the checkout to its remote, or null when it can.
 * `new`, `ingest` and `export` all push, and the CLI only warns when a push
 * fails, so a host that cannot push loses work quietly. A dry-run push to a
 * fresh ref talks to receive-pack, so a read-only credential fails it, and it
 * writes nothing and cannot be refused as non-fast-forward.
 */
export async function tasksPushUnreachable(dir: string): Promise<string | null> {
  const [, err, status] = await Open3.capture3(
    "timeout", "30", "git", "-C", dir, "push", "--dry-run", "--quiet", "origin", "HEAD:refs/heads/trailmap-push-probe",
  );
  return status.isSuccess() ? null : `git push --dry-run origin failed: ${String(err).trim() || `exit ${status.exitstatus()}`}`;
}

/**
 * Run one CLI verb. `ingest` and `export` write the checkout's own index, so
 * they start only once no `index.lock` is held, and answer a failed run when
 * it outlasts the wait; `new` commits in a scratch worktree and does not wait.
 *
 * An `ingest` that met the lock after it started runs again. An `export` does
 * not: it has already rewritten the story files, so a second run would find
 * nothing to change, commit nothing and exit 0, hiding the failure.
 */
export async function runTasksCli(args: string[], indexLockWaitSeconds = INDEX_LOCK_WAIT_SECONDS): Promise<TasksCliRun> {
  const dir = tasksContentDir();
  if (dir === null) throw new Error("TASKS_DIR names no tasks checkout");
  const limit = String(TASKS_CLI_TIMEOUT_SECONDS[args[0]!] ?? 300);
  const verb = args[0]!;
  const runOnce = async (): Promise<TasksCliRun> => {
    const [stdout, stderr, status] = await Open3.capture3(
      { TASKS_DIR: dir }, "timeout", "-k", "10", limit, tasksCliPath(dir), ...args, { chdir: dir },
    );
    return { verb, exitCode: status.exitstatus(), stdout: String(stdout), stderr: String(stderr) };
  };
  return withCheckoutLock(dir, async () => {
    if (verb !== "ingest" && verb !== "export") return runOnce();
    const lock = await indexLockPath(dir);
    const deadline = Date.now() + indexLockWaitSeconds * 1000;
    for (;;) {
      if (!(await isReleasedBy(lock, deadline))) {
        return { verb, exitCode: 1, stdout: "", stderr: `error: ${lock} was still held after ${indexLockWaitSeconds}s` };
      }
      const run = await runOnce();
      const metLock = isTasksCliFailure(run) && MET_INDEX_LOCK.test(run.stderr);
      if (verb !== "ingest" || !metLock || Date.now() >= deadline) return run;
    }
  });
}

async function indexLockPath(dir: string): Promise<string> {
  const [out, err, status] = await Open3.capture3("git", "-C", dir, "rev-parse", "--path-format=absolute", "--git-path", "index.lock");
  if (!status.isSuccess()) throw new Error(`${dir} is not a git checkout: ${String(err).trim()}`);
  return String(out).trim();
}

/** Wait for `lock` to go, until `deadline`; false when it is still there then. */
async function isReleasedBy(lock: string, deadline: number): Promise<boolean> {
  while (await getFs().exists(lock)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, INDEX_LOCK_POLL_MS));
  }
  return true;
}

/** The run died rather than answered: a signal, or the timeout. */
export function isTasksCliCrash(run: TasksCliRun): boolean {
  return run.exitCode === null || TIMED_OUT_EXITS.has(run.exitCode);
}

/** A run that did not do its work: a non-zero exit, a commit it could not push, or an ingest that could not sync. */
export function isTasksCliFailure(run: TasksCliRun): boolean {
  return run.exitCode !== 0 || UNPUSHED.test(run.stderr) || (run.verb === "ingest" && UNSYNCED.test(run.stderr));
}

/** The CLI's stderr verbatim, its leading `error: ` dropped, for a failed run; else null. */
export function tasksCliError(run: TasksCliRun): string | null {
  if (!isTasksCliFailure(run)) return null;
  if (isTasksCliCrash(run)) return `tasks timed out or was killed (exit ${run.exitCode ?? "on a signal"})\n${run.stderr}`.trim();
  return run.stderr.trim().replace(/^error: /, "") || `tasks exited ${run.exitCode}`;
}

/** The constant Zeitwerk expects of this file, bundling the named exports. */
export const TasksCli = {
  isTasksSyncEnabled, tasksCliPath, tasksCliMissing, tasksPushUnreachable, runTasksCli, isTasksCliCrash, isTasksCliFailure, tasksCliError,
};
