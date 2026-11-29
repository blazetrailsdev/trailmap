/**
 * One parity_days row for scripts/drive-e2e.ts, so /graphs/parity renders its
 * chart and runs parity-draw.js. `E2E_PARITY=remove` takes it out again: the
 * hub may be one the caller named rather than a throwaway. The row is dated
 * today, inside the chart's default window, and keyed by a PR number no
 * merged trails PR has.
 */
import { env } from "@blazetrails/ruby-compat";
import { Hub } from "../app/models/hub.ts";
import { ParityDay } from "../app/models/parity-day.ts";
import { loadHubSchemas } from "../lib/model-schemas.ts";
import { hubDatabaseConfig } from "../config/database.ts";

const pr = 900900;
await Hub.establishConnection(hubDatabaseConfig());
await loadHubSchemas();
await ParityDay.where({ pr_number: pr }).deleteAll();
if (env.E2E_PARITY !== "remove") {
  await ParityDay.insertAll([
    {
      metric: "api",
      package: "arel",
      day: new Date().toISOString().slice(0, 10),
      pr_number: pr,
      matched: 15,
      total: 20,
      percent: 75,
      gaps: { misplaced: 1, missing: 4 },
    },
  ]);
}
await Hub.connectionHandler.clearAllConnectionsBang();
