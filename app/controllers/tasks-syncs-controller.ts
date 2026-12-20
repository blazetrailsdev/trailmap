import { TasksSyncJob } from "../jobs/tasks-sync-job.ts";
import { isTasksSyncEnabled } from "../models/tasks-cli.ts";
import { ApiController } from "./api-controller.ts";

/**
 * `POST /tasks-sync`: ringo's "ingest after a tasks merge"
 * (btwhooks `webhook/tasksingest.go`), queued as a TasksSyncJob. A request
 * that arrives while one is still queued collapses into it. A 404 until
 * `TRAILMAP_TASKS_SYNC=1`.
 */
export class TasksSyncsController extends ApiController {
  async create(): Promise<void> {
    if (!isTasksSyncEnabled()) {
      await this.render({ json: { error: "tasks sync is off (TRAILMAP_TASKS_SYNC)" }, status: 404 });
      return;
    }
    const queued = await TasksSyncJob.isQueued();
    if (!queued) await TasksSyncJob.performLater("ingest");
    await this.render({ json: { queued: true, collapsed: queued }, status: 202 });
  }
}
