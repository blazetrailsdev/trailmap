import { Trails } from "@blazetrails/trailties";
import { primaryDatabaseConfig } from "../database.ts";

/**
 * Refuse to serve without a task database, as hub-database.ts does without a
 * hub: `GET /up` reads no row, so such a process would look healthy and 500 on
 * every page that does. As in Rails, connecting is lazy and the framework does
 * not refuse by itself.
 *
 * Only production can be without one: config/database.ts gives development and
 * test a scratch file.
 */
export function checkTasksDatabase(): void {
  if (primaryDatabaseConfig().database) return;
  throw new Error(
    "TASKS_DATABASE is not set, so every page that reads a story or an RFC would fail. " +
      "Point it at the tasks checkout's .git/tasks.db; see docs/deploy.md.",
  );
}

Trails.application.server(checkTasksDatabase);
