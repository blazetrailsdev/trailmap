import { StatsSyncRecord } from "./stats-sync-record.ts";

/** What one commit's comparison covered, or why it did not run (`not-run`) or was not read (`unread`). */
export class RunCoverage extends StatsSyncRecord {
  static {
    this.tableName = "run_coverage";
  }
}
