import { describe, expect, it } from "vitest";
import { Job } from "@blazetrails/solid-queue";
import { Dir, Open3 } from "@blazetrails/ruby-compat";
import { TasksSyncJob } from "../../app/jobs/tasks-sync-job.ts";
import { tasksCliMissing, tasksPushUnreachable } from "../../app/models/tasks-cli.ts";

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
    await Open3.capture2e({ D: dir }, `mkdir -p "$D/bin" "$D/node_modules/.bin" && touch "$D/bin/tasks" "$D/node_modules/.bin/esbuild" "$D/node_modules/.bin/tsx"`);
    expect(await tasksCliMissing(dir)).toContain("node_modules/.bin/markdownlint-cli2 is missing");
    await Open3.capture2e({ D: dir }, `touch "$D/node_modules/.bin/markdownlint-cli2"`);
    expect(await tasksCliMissing(dir)).toContain("node_modules/.bin/lint-staged is missing");
    await Open3.capture2e({ D: dir }, `touch "$D/node_modules/.bin/lint-staged"`);
    expect(await tasksCliMissing(dir)).toBeNull();
  });
});

describe("tasksPushUnreachable", () => {
  it("is null for a reachable remote, and says why for none", async () => {
    const root = Dir.mktmpdir("tasks-push");
    await Open3.capture2e({ R: root }, `git init -q --bare -b main "$R/origin.git" && git init -q -b main "$R/tasks" && cd "$R/tasks" && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m seed && git push -q "$R/origin.git" main`);
    expect(await tasksPushUnreachable(`${root}/tasks`)).toContain("git push --dry-run origin failed");
    await Open3.capture2e({ R: root }, `git -C "$R/tasks" remote add origin "$R/origin.git"`);
    expect(await tasksPushUnreachable(`${root}/tasks`)).toBeNull();
  });
});
