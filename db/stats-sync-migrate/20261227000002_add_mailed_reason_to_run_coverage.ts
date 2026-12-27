import { Migration } from "@blazetrails/activerecord";

/** The `reason` of an `unread` row StatsSyncJob last mailed. NULL: none was, so rows from before this are mailed once. */
export class AddMailedReasonToRunCoverage extends Migration.get(8) {
  async change(): Promise<void> {
    await this.addColumn("run_coverage", "mailed_reason", "string");
  }
}
