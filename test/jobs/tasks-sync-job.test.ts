import { describe, expect, it } from "vitest";
import { Job } from "@blazetrails/solid-queue";
import { Dir, Open3 } from "@blazetrails/ruby-compat";
import { TasksSyncJob } from "../../app/jobs/tasks-sync-job.ts";
import { tasksCliMissing } from "../../app/models/tasks-cli.ts";

describe("TasksSyncJob.isQueued", () => {
  it("is true only while a TasksSyncJob waits unclaimed", async () => {
    const conn = await Job.leaseConnection();
    await conn.execute(
      "CREATE TABLE solid_queue_jobs (id integer PRIMARY KEY, queue_name varchar NOT NULL, class_name varchar NOT NULL, arguments text, priority integer DEFAULT 0, active_job_id varchar, scheduled_at datetime, finished_at datetime, concurrency_key varchar, created_at datetime NOT NULL, updated_at datetime NOT NULL)",
    );
    for (const table of ["solid_queue_claimed_executions", "solid_queue_failed_executions"]) {
      await conn.execute(`CREATE TABLE ${table} (id integer PRIMARY KEY, job_id bigint NOT NULL, process_id bigint, error text, created_at datetime NOT NULL)`);
    }
    expect(await TasksSyncJob.isQueued()).toBe(false);
    await conn.execute(
      "INSERT INTO solid_queue_jobs (id, queue_name, class_name, created_at, updated_at) VALUES (7, 'default', 'TasksSyncJob', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    );
    expect(await TasksSyncJob.isQueued()).toBe(true);
    await conn.execute(`INSERT INTO solid_queue_claimed_executions (job_id, created_at) VALUES (7, CURRENT_TIMESTAMP)`);
    expect(await TasksSyncJob.isQueued()).toBe(false);
  });
});

describe("tasksCliMissing", () => {
  it("names what the checkout lacks, and nothing once it has it all", async () => {
    expect(await tasksCliMissing(null)).toBe("TASKS_DIR names no tasks checkout");
    const dir = Dir.mktmpdir("tasks-cli-missing");
    expect(await tasksCliMissing(dir)).toBe(`${dir}/bin/tasks is missing; run \`pnpm install\` in ${dir}`);
    await Open3.capture2e({ D: dir }, `mkdir -p "$D/bin" "$D/node_modules/.bin" && touch "$D/bin/tasks" "$D/node_modules/.bin/esbuild"`);
    expect(await tasksCliMissing(dir)).toContain("node_modules/.bin/tsx is missing");
    await Open3.capture2e({ D: dir }, `touch "$D/node_modules/.bin/tsx"`);
    expect(await tasksCliMissing(dir)).toBeNull();
  });
});
