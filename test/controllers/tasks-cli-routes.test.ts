/**
 * The loopback routes that read the tasks checkout or run the tasks CLI:
 * `GET /stories/:id/body`, `POST /stories` and `POST /tasks-sync`.
 *
 * The CLI is a stand-in `bin/tasks` that records its argv and answers the
 * way the real one does for the cases under test — the refusals' text is the
 * CLI's (tasks `src/authoring.ts`), which `statsfixer.go` matches verbatim.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dir, Open3, getFs, setEnv } from "@blazetrails/ruby-compat";
import { setX } from "../support/config-x.ts";
import { Story } from "../../app/models/story.ts";
import { StoriesController } from "../../app/controllers/stories-controller.ts";
import { TasksSyncsController } from "../../app/controllers/tasks-syncs-controller.ts";
import { TasksSyncJob } from "../../app/jobs/tasks-sync-job.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

const FAKE_CLI = `#!/bin/sh
printf '%s\\n' "$@" > "$TASKS_DIR/argv"
echo "$1" >> "$TASKS_DIR/verbs"
[ "$1" = export ] && [ -f "$TASKS_DIR/fail-export" ] && { echo "error: export broke" >&2; exit 1; }
for a in "$@"; do case "$prev" in --body-file) cat "$a" > "$TASKS_DIR/body";; esac; prev="$a"; done
case "$3" in
  exists) echo "error: rfcs/$2/stories/exists.md already exists" >&2; exit 1;;
esac
case "$2" in
  0006-closed) echo "error: RFC $2 is closed — file the story against an open RFC." >&2; exit 1;;
esac
echo "created rfcs/$2/stories/$3.md"
`;

const SHELLY_TITLE = 'A title; echo "$HOME" `id` > out';

let checkout = "";

beforeEach(async () => {
  checkout = `${Dir.mktmpdir("tasks-cli")}/tasks`;
  const [out, status] = await Open3.capture2e({ DIR: checkout }, `git init -q -b main "$DIR" && mkdir -p "$DIR/bin" "$DIR/rfcs/0001-x/stories"`);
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
    expect(body.error).toBe("RFC 0006-closed is closed — file the story against an open RFC.");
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

  it("raises with the CLI's error when a verb fails", async () => {
    setEnv("TRAILMAP_TASKS_SYNC", "1");
    await getFs().writeFile!(`${checkout}/fail-export`, "");
    await expect(new TasksSyncJob().perform("sync")).rejects.toThrow("tasks export exited 1: export broke");
  });
});
