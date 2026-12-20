import { Duration } from "@blazetrails/activesupport";
import { ClaimedExecution, FailedExecution, Job } from "@blazetrails/solid-queue";
import { isTasksSyncEnabled, runTasksCli, tasksCliError } from "../models/tasks-cli.ts";
import { ApplicationJob } from "./application-job.ts";

export type TasksSyncMode = "sync" | "ingest";

/**
 * The CLI's `ingest`, then `export` for the hourly run, against TASKS_DIR —
 * the schedule ringo ran (btwhooks `webhook/tasksingest.go:45-147`). Inert
 * unless `TRAILMAP_TASKS_SYNC=1`. The concurrency limit keeps one run at a
 * time; the checkout lock keeps it off `rfc-status`'s commits.
 */
export class TasksSyncJob extends ApplicationJob {
  static {
    this.limitsConcurrency({ key: "tasks_sync", to: 1, duration: Duration.hours(1) });
  }

  async perform(mode: TasksSyncMode = "sync"): Promise<void> {
    if (!isTasksSyncEnabled()) return;
    const verbs = mode === "sync" ? ["ingest", "export"] : ["ingest"];
    for (const verb of verbs) {
      const run = await runTasksCli([verb]);
      if (run.exitCode !== 0) {
        const message = `tasks ${verb} exited ${run.exitCode}: ${tasksCliError(run)}`;
        (TasksSyncJob.logger as { error?(m: string): void } | null)?.error?.(`[TasksSyncJob] ${message}`);
        throw new Error(message);
      }
    }
  }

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
