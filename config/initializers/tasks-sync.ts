import { tasksContentDir } from "../tasks-content.ts";
import { isTasksSyncEnabled, tasksCliMissing } from "../../app/models/tasks-cli.ts";

// With the handoff switch on, a checkout that cannot run the CLI fails the
// boot instead of failing every hourly run quietly.
if (isTasksSyncEnabled()) {
  const missing = await tasksCliMissing(tasksContentDir());
  if (missing !== null) throw new Error(`TRAILMAP_TASKS_SYNC=1 but the tasks CLI cannot run: ${missing}`);
}
