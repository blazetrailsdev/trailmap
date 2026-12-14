import { StatsSyncRecord } from "./stats-sync-record.ts";

export class EmptyJobAnnotation extends StatsSyncRecord {
  static {
    this.tableName = "empty_job_annotations";
    this.primaryKey = "job_id";
  }
}
