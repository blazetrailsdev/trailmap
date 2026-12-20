import { tasksContentDir } from "../tasks-content.ts";
import { isTasksSyncEnabled, tasksCliMissing, tasksPushUnreachable } from "../../app/models/tasks-cli.ts";

// With the handoff switch on, a checkout that cannot run the CLI, or cannot
// reach its remote, fails the boot instead of failing every run quietly.
if (isTasksSyncEnabled()) {
  const dir = tasksContentDir();
  const missing = (await tasksCliMissing(dir)) ?? (await tasksPushUnreachable(dir!));
  if (missing !== null) throw new Error(`TRAILMAP_TASKS_SYNC=1 but the tasks CLI cannot run: ${missing}`);
}
