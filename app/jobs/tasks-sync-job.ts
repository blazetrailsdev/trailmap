import { Duration } from "@blazetrails/activesupport";
import { ClaimedExecution, FailedExecution, Job } from "@blazetrails/solid-queue";
import { isTasksCliFailure, isTasksSyncEnabled, runTasksCli, tasksCliError } from "../models/tasks-cli.ts";
import { ApplicationJob } from "./application-job.ts";

export type TasksSyncMode = "sync" | "ingest";

/**
 * The CLI's `ingest`, then `export` for the hourly run, against TASKS_DIR —
 * the schedule ringo ran (btwhooks `webhook/tasksingest.go:45-147`). As
 * there, `export` runs even when `ingest` failed; the job raises after both,
 * so a failed run is logged and reported to Bugsink. A commit the CLI could
 * not push counts as a failure. Inert unless `TRAILMAP_TASKS_SYNC=1`. The
 * concurrency limit keeps one run at a time; the checkout lock keeps it off
 * `rfc-status`'s commits.
 */
export class TasksSyncJob extends ApplicationJob {
  static {
    this.limitsConcurrency({ key: "tasks_sync", to: 1, duration: Duration.hours(1) });
  }

  async perform(mode: TasksSyncMode = "sync"): Promise<void> {
    if (!isTasksSyncEnabled()) return;
    const failures: string[] = [];
    for (const verb of mode === "sync" ? ["ingest", "export"] : ["ingest"]) {
      const run = await runTasksCli([verb]);
      if (!isTasksCliFailure(run)) continue;
      const message = `tasks ${verb} exited ${run.exitCode ?? "on a signal"}: ${tasksCliError(run)}`;
      (TasksSyncJob.logger as { error?(m: string): void } | null)?.error?.(`[TasksSyncJob] ${message}`);
      failures.push(message);
    }
    if (failures.length) throw new Error(failures.join("\n"));
  }

  /**
   * Not mailed: the queue's executor reports the raised error to `Trails.error`,
   * which sends it to Bugsink (config/initializers/error-reporting.ts).
   */
  override async mailFailure(): Promise<void> {}

  /** A TasksSyncJob enqueued and not yet picked up, which a new ingest request collapses into. */
  static async isQueued(): Promise<boolean> {
    const ids = (await Job.where({ class_name: "TasksSyncJob", finished_at: null }).pluck("id")) as number[];
    if (!ids.length) return false;
    const taken = new Set([
      ...((await ClaimedExecution.where({ job_id: ids }).pluck("job_id")) as number[]),
      ...((await FailedExecution.where({ job_id: ids }).pluck("job_id")) as number[]),
    ]);
    return ids.some((id) => !taken.has(id));
  }
}
