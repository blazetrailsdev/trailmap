/**
 * The loopback routes that read the tasks checkout or run the tasks CLI:
 * `GET /stories/:id/body`, `POST /stories` and `POST /tasks-sync`.
 *
 * The CLI is a stand-in `bin/tasks` that records its argv and answers the
 * way the real one does for the cases under test: the refusals' text is the
 * CLI's (tasks `src/authoring.ts`, `src/export.ts` `pushMain`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dir, Open3, env, getFs, setEnv } from "@blazetrails/ruby-compat";
import { Trails } from "@blazetrails/trailties";
import { Pool } from "@blazetrails/solid-queue/pool";
import { setX } from "../support/config-x.ts";
import { Story } from "../../app/models/story.ts";
import { StoriesController } from "../../app/controllers/stories-controller.ts";
import { TasksSyncsController } from "../../app/controllers/tasks-syncs-controller.ts";
import { TasksSyncJob } from "../../app/jobs/tasks-sync-job.ts";
import { ApplicationMailer } from "../../app/mailers/application-mailer.ts";
import { runTasksCli } from "../../app/models/tasks-cli.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

const FAKE_CLI = `#!/bin/sh
printf '%s\\n' "$@" > "$TASKS_DIR/argv"
echo "$1" >> "$TASKS_DIR/verbs"
[ "$1" = "$(cat "$TASKS_DIR/meets-lock" 2>/dev/null)" ] && { rm "$TASKS_DIR/meets-lock"; echo "fatal: Unable to create '$TASKS_DIR/.git/index.lock': File exists." >&2; exit 1; }
[ "$1" = ingest ] && [ -f "$TASKS_DIR/stale-ingest" ] && { echo "warning: could not sync main before ingest: offline" >&2; exit 0; }
[ "$1" = ingest ] && [ -f "$TASKS_DIR/fail-ingest" ] && { echo "error: ingest broke" >&2; exit 1; }
[ "$1" = export ] && [ -f "$TASKS_DIR/fail-export" ] && { echo "error: export broke" >&2; exit 1; }
for a in "$@"; do case "$prev" in --body-file) cat "$a" > "$TASKS_DIR/body";; esac; prev="$a"; done
case "$3" in
  crash) kill -KILL $$;;
  synced-late) echo "created rfcs/$2/stories/$3.md"; echo "warning: could not sync main before ingest: offline" >&2; exit 0;;
  unpushed) printf '%s\\n' "warning: tasks new committed locally but could not push: denied" "  the work is on local main; push it or the next run will." >&2; exit 0;;
  exists) echo "error: rfcs/$2/stories/exists.md already exists" >&2; exit 1;;
esac
case "$2" in
  0006-closed) printf '%s\\n' "error: RFC $2 is closed — it cannot take new stories." '  A closed RFC holding an unfinished story fails \`pnpm validate\`.' >&2; exit 1;;
esac
echo "created rfcs/$2/stories/$3.md"
`;

const SHELLY_TITLE = 'A title; echo "$HOME" `id` > out';

let checkout = "";

beforeEach(async () => {
  checkout = `${Dir.mktmpdir("tasks-cli")}/tasks`;
  const [out, status] = await Open3.capture2e({ DIR: checkout }, `git init -q -b main "$DIR" && mkdir -p "$DIR/bin" "$DIR/rfcs/0001-x/stories" "$DIR/node_modules/.bin" && touch "$DIR/node_modules/.bin/esbuild" "$DIR/node_modules/.bin/tsx" "$DIR/node_modules/.bin/markdownlint-cli2" "$DIR/node_modules/.bin/lint-staged"`);
  if (!status.isSuccess()) throw new Error(out);
  await getFs().writeFile!(`${checkout}/bin/tasks`, FAKE_CLI);
  await Open3.capture2e({ F: `${checkout}/bin/tasks` }, `chmod +x "$F"`);
  await getFs().writeFile!(`${checkout}/rfcs/0001-x/stories/s1.md`, "---\ntitle: s1\n---\n\n# s1\n\nThe prose.\n");
  setX("tasks", "dir", checkout);
});

afterEach(() => setEnv("TRAILMAP_TASKS_SYNC", undefined));

async function call(controller: typeof StoriesController | typeof TasksSyncsController, verb: "get" | "post", action: string, params: Record<string, unknown>) {
  const tc = await controllerTestCase(controller, { Host: "127.0.0.1" });
  if (verb === "post") await tc.post(action, { params, as: "json" });
  else await tc.get(action, { params });
  return { status: tc.response.status, body: JSON.parse(tc.response.body) };
}

describe("GET /stories/:id/body", () => {
  it("answers the story's markdown with the frontmatter removed", async () => {
    await Story.create({ id: "s1", rfc_id: "0136-trailmap", status: "ready", file_path: "rfcs/0001-x/stories/s1.md" });
    const { status, body } = await call(StoriesController, "get", "body", { id: "s1" });
    expect(status).toBe(200);
    expect(body).toEqual({ markdown: "# s1\n\nThe prose.", error: "" });
  });

  it("answers a read failure as error, not a 500", async () => {
    await Story.create({ id: "moved", rfc_id: "0136-trailmap", status: "ready", file_path: "rfcs/0001-x/stories/moved.md" });
    const { status, body } = await call(StoriesController, "get", "body", { id: "moved" });
    expect(status).toBe(200);
    expect(body.markdown).toBe("");
    expect(body.error).toContain("moved.md");
  });

  it("is a 404 for an unknown id", async () => {
    const { status, body } = await call(StoriesController, "get", "body", { id: "nope" });
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'story "nope" not found' });
  });
});

describe("POST /stories", () => {
  beforeEach(() => setEnv("TRAILMAP_TASKS_SYNC", "1"));

  it("is a 404 unless TRAILMAP_TASKS_SYNC=1", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", undefined);
    const { status } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "x", title: "t" });
    expect(status).toBe(404);
    expect(await getFs().exists(`${checkout}/argv`)).toBe(false);
  });

  it("runs the CLI's new with the body in a file, as an argv array", async () => {
    const { status, body } = await call(StoriesController, "post", "create", {
      rfc: "0001-x", id: "fresh", title: SHELLY_TITLE, status: "ready", priority: 0,
      body: "## Context\n\nwhy\n", allow_empty: true,
    });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, error: null, exit_code: 0 });
    const argv = (await getFs().readFile!(`${checkout}/argv`, "utf8")).trim().split("\n");
    expect(argv.slice(0, 11)).toEqual([
      "new", "0001-x", "fresh", "--title", SHELLY_TITLE, "--status", "ready", "--priority", "0", "--allow-empty", "--body-file",
    ]);
    expect(await getFs().readFile!(`${checkout}/body`, "utf8")).toBe("## Context\n\nwhy\n");
    expect(await getFs().exists(argv[11]!)).toBe(false);
    expect(await getFs().exists(`${checkout}/out`)).toBe(false);
  });

  it("keeps the CLI's already-exists text verbatim", async () => {
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "exists", title: "t" });
    expect(status).toBe(422);
    expect(body).toEqual({ ok: false, error: "rfcs/0001-x/stories/exists.md already exists", exit_code: 1 });
  });

  it("passes on the CLI's refusal of a closed RFC", async () => {
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0006-closed", id: "late", title: "t" });
    expect(status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.error).toBe("RFC 0006-closed is closed — it cannot take new stories.\n  A closed RFC holding an unfinished story fails `pnpm validate`.");
  });

  it("refuses a value the CLI would read as a flag", async () => {
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "x", title: "--dry-run" });
    expect(status).toBe(400);
    expect(body.error).toContain("--dry-run");
    expect(await getFs().exists(`${checkout}/argv`)).toBe(false);
  });

  it("is not ok when the CLI committed but could not push", async () => {
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "unpushed", title: "t" });
    expect(status).toBe(502);
    expect(body.ok).toBe(false);
    expect(body.exit_code).toBe(0);
    expect(body.error).toContain("could not push: denied");
  });

  it("is ok when the story pushed but the ingest after it could not sync", async () => {
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "synced-late", title: "t" });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, error: null, exit_code: 0 });
  });

  it("answers a killed CLI as a crash, not a refusal", async () => {
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "crash", title: "t" });
    expect(status).toBe(500);
    expect(body.ok).toBe(false);
    expect(body.error).toContain("timed out or was killed");
  });

  it("is a 503 when the checkout cannot run the CLI", async () => {
    await getFs().rm!(`${checkout}/node_modules/.bin/markdownlint-cli2`);
    const { status, body } = await call(StoriesController, "post", "create", { rfc: "0001-x", id: "x", title: "t" });
    expect(status).toBe(503);
    expect(body.error).toContain("markdownlint-cli2 is missing");
  });
});

describe("POST /tasks-sync", () => {
  it("is a 404 unless TRAILMAP_TASKS_SYNC=1", async () => {
    const { status } = await call(TasksSyncsController, "post", "create", {});
    expect(status).toBe(404);
  });

  it("answers 202 and queues an ingest, collapsing into one already queued", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    const enqueue = vi.spyOn(TasksSyncJob, "performLater").mockResolvedValue(undefined as never);
    const queued = vi.spyOn(TasksSyncJob, "isQueued").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    try {
      expect((await call(TasksSyncsController, "post", "create", {})).status).toBe(202);
      const second = await call(TasksSyncsController, "post", "create", {});
      expect(second).toEqual({ status: 202, body: { queued: true, collapsed: true } });
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue).toHaveBeenCalledWith("ingest");
    } finally {
      enqueue.mockRestore();
      queued.mockRestore();
    }
  });
});

describe("TasksSyncJob", () => {
  const verbs = async () => ((await getFs().exists(`${checkout}/verbs`)) ? (await getFs().readFile!(`${checkout}/verbs`, "utf8")).trim().split("\n") : []);

  it("does nothing unless TRAILMAP_TASKS_SYNC=1", async () => {
    await new TasksSyncJob().perform("sync");
    expect(await verbs()).toEqual([]);
  });

  it("runs ingest then export for the hourly sync, and ingest alone when asked", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    await new TasksSyncJob().perform("sync");
    await new TasksSyncJob().perform("ingest");
    expect(await verbs()).toEqual(["ingest", "export", "ingest"]);
  });

  it("still exports when ingest fails, then raises", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    await getFs().writeFile!(`${checkout}/fail-ingest`, "");
    await expect(new TasksSyncJob().perform("sync")).rejects.toThrow("tasks ingest exited 1: ingest broke");
    expect(await verbs()).toEqual(["ingest", "export"]);
  });

  it("treats an ingest that could not sync main as a failure", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    await getFs().writeFile!(`${checkout}/stale-ingest`, "");
    await expect(new TasksSyncJob().perform("ingest")).rejects.toThrow("could not sync main before ingest: offline");
  });

  it("raises with the CLI's error when a verb fails", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    await getFs().writeFile!(`${checkout}/fail-export`, "");
    await expect(new TasksSyncJob().perform("sync")).rejects.toThrow("tasks export exited 1: export broke");
  });

  it("reports a failed run to Trails.error, as Bugsink's subscriber reads it, and mails nobody", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    const email = env.EMAIL;
    setEnv("EMAIL", "ops@example.com");
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    const subscriber = { report: vi.fn() };
    Trails.error.subscribe(subscriber);
    try {
      await getFs().writeFile!(`${checkout}/fail-ingest`, "");
      const job = new TasksSyncJob("sync") as unknown as { performNow(): Promise<unknown> };
      // The pool the worker runs jobs on, which reports what one raises.
      await new Promise<void>((resolve, reject) => {
        const pool = Pool.build({ type: "thread", size: 1, onIdle: resolve });
        pool.post({ perform: () => job.performNow() } as never).catch(reject);
      });
      expect(subscriber.report).toHaveBeenCalledTimes(1);
      const [error, options] = subscriber.report.mock.calls[0]!;
      expect(error.message).toBe("tasks ingest exited 1: ingest broke");
      expect(options).toMatchObject({ handled: false, source: "application.solid_queue" });
      expect(ApplicationMailer.deliveries).toHaveLength(0);
    } finally {
      Trails.error.unsubscribe(subscriber as never);
      setEnv("EMAIL", email);
    }
  });

  it("waits for a held index.lock to be released, then syncs", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    const lock = `${checkout}/.git/index.lock`;
    await getFs().writeFile!(lock, "");
    const sync = new TasksSyncJob().perform("sync");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await verbs()).toEqual([]);
    await getFs().rm!(lock);
    await sync;
    expect(await verbs()).toEqual(["ingest", "export"]);
  });

  it("fails without running the CLI when index.lock is never released", async () => {
    await getFs().writeFile!(`${checkout}/.git/index.lock`, "");
    const run = await runTasksCli(["export"], 0.5);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toMatch(/\.git\/index\.lock was still held after 0\.5s$/);
    expect(await verbs()).toEqual([]);
  });

  it("runs an ingest again when it met index.lock midway, but not an export", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    await getFs().writeFile!(`${checkout}/meets-lock`, "ingest");
    await new TasksSyncJob().perform("sync");
    expect(await verbs()).toEqual(["ingest", "ingest", "export"]);
    await getFs().writeFile!(`${checkout}/meets-lock`, "export");
    await expect(new TasksSyncJob().perform("sync")).rejects.toThrow("index.lock");
    expect(await verbs()).toEqual(["ingest", "ingest", "export", "ingest", "export"]);
  });
});
