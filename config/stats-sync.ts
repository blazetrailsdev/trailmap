/**
 * The repositories `StatsSyncJob` syncs, from `config.x.statsSync.repositories`
 * (`STATS_SYNC_REPOS`): `owner/repo` names, comma-separated. Unset, trails alone.
 */
import { Trails } from "@blazetrails/trailties";

const DEFAULT_REPOSITORIES = ["blazetrailsdev/trails"];

/**
 * Each name once, in the order given. A name that is not `owner/repo` raises:
 * the sync puts these in SQL and in shell commands, and a typo skipped quietly
 * would leave a repository unsynced.
 */
export function statsSyncRepositories(): string[] {
  const raw = (Trails.application!.config.x.statsSync.repositories as string | undefined) ?? "";
  const names = raw.split(",").map((name) => name.trim()).filter((name) => name !== "");
  for (const name of names) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/.test(name)) {
      throw new Error(`STATS_SYNC_REPOS: ${JSON.stringify(name)} is not an owner/repo name`);
    }
  }
  return names.length > 0 ? [...new Set(names)] : DEFAULT_REPOSITORIES;
}
