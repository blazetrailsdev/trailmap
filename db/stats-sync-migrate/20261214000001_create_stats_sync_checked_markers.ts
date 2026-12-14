import { Migration } from "@blazetrails/activerecord";

/**
 * Rows the stats sync has asked GitHub about and must not ask about again,
 * where the answer left nothing else behind to say so (as `expired_job_logs`
 * does for logs). `empty_job_annotations` holds finished jobs with no
 * annotations; `checked_merge_commits` holds merge commits whose runs, if any,
 * had all finished. Both start empty: a job that already has annotation rows
 * is kept out of the queue by those rows.
 */
export class CreateStatsSyncCheckedMarkers extends Migration.get(8) {
  async change(): Promise<void> {
    await this.createTable("empty_job_annotations", { id: false }, (t) => {
      t.integer("job_id", { primaryKey: true });
      t.integer("pr_number");
      t.string("checked_at");
    });
    await this.createTable("checked_merge_commits", { id: false }, (t) => {
      t.integer("pr_number", { primaryKey: true });
      t.string("merge_commit_sha");
      t.string("checked_at");
    });
  }
}
