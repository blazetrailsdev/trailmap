import { StatsSyncRecord } from "./stats-sync-record.ts";

export class CheckedMergeCommit extends StatsSyncRecord {
  static {
    this.tableName = "checked_merge_commits";
    this.primaryKey = ["pr_number", "repository"];
  }
}
