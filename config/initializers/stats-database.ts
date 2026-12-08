import { constantize } from "@blazetrails/activesupport";
import { Trails } from "@blazetrails/trailties";
import { hasStatsDatabase, statsDatabaseConfig } from "../database.ts";
import type { Stats } from "../../app/models/stats.ts";
import { loadStatsSchemas } from "../../lib/model-schemas.ts";
import { rethrow } from "../../lib/rethrow.ts";

/**
 * Connect the trails comparison stats to the stats database, read-only.
 *
 * The THIRD connection in this process, on the third adapter — `node-sqlite`,
 * where the task domain is better-sqlite3 and the hub is PostgreSQL. See
 * app/models/stats.ts, and config/database.ts for why a second SQLite driver.
 *
 * An unset `STATS_DB` is NOT a boot failure, which is the one place this file
 * deliberately differs from its two neighbours.
 *
 * The tasks boot and `hub-database.ts` both fail, and they are right to:
 * without those connections EVERY page 500s, so a process that comes up
 * answers dokku's `GET /up` green (the healthcheck touches no row) and then
 * fails on everything. The stats database backs exactly one page. It is also a
 * multi-gigabyte host file that only the box running the nightly sync cron
 * has, so demanding it would make trailmap undeployable anywhere else to gain
 * nothing. The correct behaviour for a missing OPTIONAL source is the page
 * saying so, which is what `ParityGraphsController` does.
 *
 * Schemas warm here for the reason they do in the other two: `columnNames()`
 * is reflection, reflection is lazy, and the metric picker asks which columns
 * exist before it runs a query. See `loadStatsSchemas`.
 *
 * Two halves, split the way a Rails app splits them. Importing this file only
 * registers the connection, and `establishConnection` opens no socket, so
 * anything that loads initializers without serving — `pnpm views` builds
 * templates this way (trails#9284) — needs no database. The I/O runs in a
 * `server` block (trails#9375), which `trails server` awaits before it binds,
 * so a misconfigured process still never serves. The named export is that
 * block, and the test calls it directly.
 */
export async function connectToStatsDatabase(): Promise<void> {
  if (!hasStatsDatabase()) return;
  await (constantize("Stats") as typeof Stats).establishConnection(statsDatabaseConfig());
  await loadStatsSchemas();
}

/**
 * Rails' `to_prepare` answer to a development reload: the reloader seats a
 * fresh `Stats` that never had a connection, so this establishes again on
 * whichever class the autoloader holds now, and warms the reloaded models'
 * schemas, which `connectToStatsDatabase` warmed only on the boot-time ones.
 * Without it the reloaded class and its subclasses resolve through
 * `ActiveRecord::Base` and read the task database.
 * `config/initializers/stats-sync-database.ts` does the same.
 *
 * Its first run, at boot, only registers the connection, for every path that
 * loads initializers without serving (`trails db`, the console, `pnpm views`):
 * `establishConnection` opens no file, and warming schemas would. The server
 * block warms them before the first request.
 */
export async function prepareStatsConnection(
  resolve: (name: string) => unknown = constantize,
  config: Record<string, unknown> | null = hasStatsDatabase() ? statsDatabaseConfig() : null,
  warmSchemas = true,
): Promise<void> {
  if (!config) return;
  await (resolve("Stats") as typeof Stats).establishConnection(config);
  if (warmSchemas) await loadStatsSchemas((model) => resolve(model.name) as typeof model);
}

let booted = false;
Trails.application.config.toPrepare(() => {
  // Unawaitable here, so a failure is rethrown where it would have surfaced unhandled.
  prepareStatsConnection(constantize, undefined, booted).catch(rethrow);
  booted = true;
});
Trails.application.server(connectToStatsDatabase);
