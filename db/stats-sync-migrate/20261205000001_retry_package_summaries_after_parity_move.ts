import { Migration } from "@blazetrails/activerecord";

/**
 * trails#11028 moved `package-summary.json` inside the `parity-outputs-<sha>`
 * artifact, and until trailmap#255 the sync read only the old path, so it
 * recorded every commit from trails#11028 on as missing an artifact. Those
 * rows are never retried; deleting them lets the next sync store their
 * summaries. A commit whose artifact has since expired is recorded again.
 */
export class RetryPackageSummariesAfterParityMove extends Migration.get(8) {
  async up(): Promise<void> {
    await this.execute(
      "DELETE FROM sync_log WHERE missing_artifact IN (SELECT head_sha FROM workflow_runs WHERE pr_number >= 11028)",
    );
  }
}
