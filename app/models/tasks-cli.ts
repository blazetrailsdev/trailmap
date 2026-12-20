/**
 * The tasks CLI (`<TASKS_DIR>/bin/tasks`), run by trailmap against its own
 * checkout. Every run holds the checkout lock, so a CLI commit never
 * interleaves with `rfc-status`'s or with another run's.
 *
 * Arguments reach the CLI as an argv array, never through a shell.
 */
import { Open3, env, getFs } from "@blazetrails/ruby-compat";
import { tasksContentDir } from "../../config/tasks-content.ts";
import { withCheckoutLock } from "./checkout-lock.ts";

export interface TasksCliRun {
  exitCode: number;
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
  for (const needed of [tasksCliPath(dir), `${dir}/node_modules/.bin/esbuild`, `${dir}/node_modules/.bin/tsx`]) {
    if (!(await fs.exists(needed))) return `${needed} is missing; run \`pnpm install\` in ${dir}`;
  }
  return null;
}

export async function runTasksCli(args: string[]): Promise<TasksCliRun> {
  const dir = tasksContentDir();
  if (dir === null) throw new Error("TASKS_DIR names no tasks checkout");
  return withCheckoutLock(dir, async () => {
    const [stdout, stderr, status] = await Open3.capture3({ TASKS_DIR: dir }, tasksCliPath(dir), ...args, { chdir: dir });
    return { exitCode: status.exitstatus() ?? 1, stdout: String(stdout), stderr: String(stderr) };
  });
}

/** The CLI's own `error: …` lines, the text it prints for a refusal. */
export function tasksCliError(run: TasksCliRun): string | null {
  if (run.exitCode === 0) return null;
  const errors = run.stderr.split("\n").filter((line) => line.startsWith("error: ")).map((line) => line.slice(7));
  return errors.length ? errors.join("\n") : run.stderr.trim() || `tasks exited ${run.exitCode}`;
}

/** The constant Zeitwerk expects of this file, bundling the named exports. */
export const TasksCli = { isTasksSyncEnabled, tasksCliPath, tasksCliMissing, runTasksCli, tasksCliError };
