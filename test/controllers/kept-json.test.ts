/**
 * `/index`, `/events` and an unfiltered `/stories` answer from the body an
 * earlier request rendered (`ApiController#_renderKept`). The kept body must be
 * the same answer, and must go as soon as `tasks.db` changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notifications } from "@blazetrails/activesupport";
import { TestCase } from "@blazetrails/activesupport/test-case";
import { ReadModelsController } from "../../app/controllers/read-models-controller.ts";
import { ProbesController } from "../../app/controllers/probes-controller.ts";
import { StoriesController } from "../../app/controllers/stories-controller.ts";
import { Event } from "../../app/models/event.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";
import { withoutFixtures, withoutTransactionalTests } from "../support/transactional-tests.ts";

// Nothing is kept inside a transaction, so these commit, and clean up after themselves.
withoutTransactionalTests(TestCase);
withoutFixtures(TestCase);

type Api = typeof ReadModelsController | typeof StoriesController | typeof ProbesController;

async function get(controller: Api, action: string, params: Record<string, string> = {}) {
  const tc = await controllerTestCase(controller, { Host: "127.0.0.1" });
  await tc.get(action, { params });
  return { status: tc.response.status, type: tc.response.contentType, body: String(tc.response.body) };
}

async function clear(): Promise<void> {
  await Event.where({ story_id: "kept-story" }).deleteAll();
  await Story.where({ id: "kept-story" }).deleteAll();
  await Rfc.where({ id: "9999-kept" }).deleteAll();
}

beforeEach(async () => {
  await clear();
  await Rfc.create({ id: "9999-kept", status: "active" });
  await Story.create({ id: "kept-story", rfc_id: "9999-kept", status: "ready", title: "before <b> & after" });
  await Event.create({ at: "2026-09-01T00:00:00Z", verb: "new", story_id: "kept-story" });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await clear();
});

describe("a kept JSON body", () => {
  const cases: [string, Api, string][] = [
    ["/index", ReadModelsController, "index"],
    ["/events", ReadModelsController, "events"],
    ["/stories", StoriesController, "index"],
  ];

  it.each(cases)("%s: the second answer is the first, byte for byte, and is not built again", async (_path, controller, action) => {
    const first = await get(controller, action);
    const plucks = [vi.spyOn(Story, "pluck"), vi.spyOn(Event, "order"), vi.spyOn(Rfc, "order")];
    const second = await get(controller, action);

    expect(first.status).toBe(200);
    expect(first.body).toContain("kept-story");
    expect(second).toEqual(first);
    for (const pluck of plucks) expect(pluck).not.toHaveBeenCalled();
  });

  it.each(cases)("%s: a write is in the next answer", async (_path, controller, action) => {
    await get(controller, action);
    await Story.where({ id: "kept-story" }).updateAll({ title: "retitled" });
    await Event.create({ at: "2026-09-02T00:00:00Z", verb: "retitled", story_id: "kept-story" });

    expect((await get(controller, action)).body).toContain("retitled");
  });

  it("/stories: a filtered list is not answered from the unfiltered body", async () => {
    await get(StoriesController, "index");
    const { body } = await get(StoriesController, "index", { status: "blocked" });

    expect(JSON.parse(body).map((story: { id: string }) => story.id)).not.toContain("kept-story");
  });
});

describe("GET /up/deep", () => {
  it("reads every table the queue is ranked from again, though the rows are kept", async () => {
    await get(StoriesController, "ready");
    await get(ProbesController, "deep");
    const sql: string[] = [];
    const subscription = Notifications.subscribe("sql.active_record", (event) => {
      sql.push(String(event.payload["sql"]));
    });
    try {
      expect((await get(ProbesController, "deep")).status).toBe(200);
    } finally {
      Notifications.unsubscribe(subscription);
    }

    for (const table of ["stories", "rfcs", "story_deps", "story_rfc_deps", "story_paths", "story_packages"]) {
      expect(sql.filter((statement) => statement.includes(`FROM "${table}"`)), table).not.toEqual([]);
    }
  });
});
