import { constantize } from "@blazetrails/activesupport";
import { Trails } from "@blazetrails/trailties";
import { hasStatsDatabase } from "../database.ts";
import { loadStatsSchemas } from "../../lib/model-schemas.ts";
import { rethrow } from "../../lib/rethrow.ts";

/**
 * Warm the stats models' columns, when `STATS_DB` names a database to read.
 *
 * It opens no connection of its own: `Stats` (app/models/stats.ts) connects to
 * the `stats` entry of config/database.ts, on boot and after a development
 * reload alike. The warm-up is for `columnNames()`, which is reflection and
 * lazy: the metric picker asks which columns exist before it runs a query. See
 * `loadStatsSchemas`.
 *
 * An unset `STATS_DB` is NOT a boot failure, which is the one place this file
 * deliberately differs from `hub-database.ts` and the tasks boot. Without those
 * EVERY page 500s. The stats database backs exactly one page, from a
 * multi-gigabyte host file that only the box running the nightly sync has, so
 * demanding it would make trailmap undeployable anywhere else to gain nothing.
 * The page says the source is missing, which is what `ParityGraphsController`
 * does.
 *
 * `constantize`, because a development reload seats fresh models whose columns
 * the boot-time warm-up never reached.
 */
export async function warmStatsSchemas(): Promise<void> {
  if (hasStatsDatabase()) await loadStatsSchemas((model) => constantize(model.name) as typeof model);
}

// Boot's own prepare run is skipped: a process that loads the initializers
// without serving must open no file, and the server block covers one that does.
let booted = false;
Trails.application.config.toPrepare(() => {
  // Unawaitable here, so a failure is rethrown where it would have surfaced unhandled.
  if (booted) warmStatsSchemas().catch(rethrow);
  booted = true;
});
Trails.application.server(warmStatsSchemas);
