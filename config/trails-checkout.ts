/**
 * The local trails checkout, which the package pages read each package's
 * `parity.config.ts` from.
 *
 * `TRAILS_DIR` names it. Unset, it is `trails/` beside the tasks checkout,
 * which is how the host lays them out: the app's one storage mount is their
 * shared parent directory, so production needs no variable and no new mount.
 *
 * `TRAILS_DIR` is `config.x.trails.dir`.
 */
import { Trails } from "@blazetrails/trailties";
import { tasksContentDir } from "./tasks-content.ts";

/** The trails checkout, or null when neither `TRAILS_DIR` nor the tasks checkout names one. */
export function trailsCheckoutDir(): string | null {
  const dir = (Trails.application!.config.x.trails.dir as string | undefined)?.trim();
  if (dir) return dir.replace(/\/+$/, "");
  const tasks = tasksContentDir();
  return tasks ? tasks.replace(/\/[^/]+$/, "/trails") : null;
}
