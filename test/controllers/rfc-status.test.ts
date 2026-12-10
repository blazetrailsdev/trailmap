import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setX } from "../support/config-x.ts";
import { Dir, Open3, getFs, setEnv } from "@blazetrails/ruby-compat";
import { Event } from "../../app/models/event.ts";
import { Rfc } from "../../app/models/rfc.ts";
import { Story } from "../../app/models/story.ts";
import { rfcReadyDrafts, rfcStatusMoves, rfcStatusSet } from "../../app/models/rfc-status.ts";
import { ApplicationController } from "../../app/controllers/application-controller.ts";
import { RfcPagesController } from "../../app/controllers/rfc-pages-controller.ts";
import { controllerTestCase } from "../support/controller-test-case.ts";

let checkout = "";
let origin = "";

async function sh(command: string): Promise<string> {
  const [output, status] = await Open3.capture2e({ CHECKOUT: checkout, ORIGIN: origin }, command);
  if (!status.isSuccess()) throw new Error(`${command}: ${output}`);
  return output.trim();
}

async function post(action: string, params: Record<string, string>): Promise<{ status: number; body: string; location: string | null }> {
  const tc = await controllerTestCase(RfcPagesController);
  await tc.post(action, { params });
  return { status: tc.response.status, body: tc.response.body, location: tc.response.headers.get("location") ?? null };
}

async function rfc(id: string, status: string, updated = "updated: 2026-01-01"): Promise<void> {
  const file = `rfcs/${id}/README.md`;
  await sh(`mkdir -p "$CHECKOUT/rfcs/${id}"`);
  await getFs().writeFile!(`${checkout}/${file}`, `---\ntitle: ${id}\nstatus: ${status}\n${updated}\n---\n\n# ${id}\n`);
  await Rfc.create({ id, status, title: id, file_path: file });
}

beforeEach(async () => {
  const root = Dir.mktmpdir("rfc-status");
  checkout = `${root}/tasks`;
  origin = `${root}/origin.git`;
  await sh(`git init -q --bare -b main "$ORIGIN" && git init -q -b main "$CHECKOUT"`);
  setX("tasks", "dir", checkout);

  await rfc("0001-draft", "draft");
  await rfc("0002-active", "active");
  await rfc("0003-postponed", "postponed");
  await rfc("0004-open", "active");
  await rfc("0005-finished", "active");
  await rfc("0006-closed", "closed");
  await rfc("0007-drafts", "active");
  await Story.create({ id: "open-1", rfc_id: "0004-open", status: "ready" });
  await Story.create({ id: "open-2", rfc_id: "0004-open", status: "done" });
  // Finished without a save, or the auto-close (rfc-close.ts) gets there first.
  await Story.create({ id: "gone", rfc_id: "0005-finished", status: "ready" });
  await Story.where({ id: "gone" }).updateAll({ status: "closed" });
  await rfc("0008-finished-parked", "postponed");
  await rfc("0009-blank-reason", "draft");
  await rfc("0010-hooked", "draft");
  await rfc("0011-listy", "draft", "updated:\n  - 2026-01-01");
  await rfc("0012-conflict", "draft");
  await rfc("0013-together-a", "draft");
  await rfc("0014-together-b", "draft");
  await rfc("0015-csrf", "draft");
  await rfc("0016-quiet", "active");
  await rfc("0017-direct", "draft");
  await rfc("0018-direct-drafts", "active");
  await Story.create({ id: "dd-1", rfc_id: "0018-direct-drafts", status: "draft" });
  await Story.create({ id: "dd-2", rfc_id: "0018-direct-drafts", status: "draft" });
  await Story.create({ id: "parked-done", rfc_id: "0008-finished-parked", status: "ready" });
  await Story.where({ id: "parked-done" }).updateAll({ status: "done" });
  await Story.create({ id: "d-1", rfc_id: "0007-drafts", status: "draft" });
  await Story.create({ id: "d-2", rfc_id: "0007-drafts", status: "draft" });
  await Story.create({ id: "d-3", rfc_id: "0007-drafts", status: "ready" });

  await sh(
    `cd "$CHECKOUT" && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm seed && git remote add origin "$ORIGIN" && git push -q origin main`,
  );
  for (const who of ["AUTHOR", "COMMITTER"]) {
    setEnv(`GIT_${who}_NAME`, "trailmap");
    setEnv(`GIT_${who}_EMAIL`, "trailmap@localhost");
  }
});

/** Each move: the row, the event, the committed frontmatter and the push. */
async function expectMoved(id: string, from: string, to: string): Promise<void> {
  const { status, location, body } = await post("move", { id, status: to });
  expect(status, body.match(/flash-error">([^<]*)/)?.[1]).toBe(303);
  expect(location).toContain(`/rfc/${id}`);
  expect((await Rfc.find(id)).status).toBe(to);
  const event = await Event.where({ verb: "rfc-status", rfc_id: id }).last();
  expect(JSON.parse(event!.detail!)).toMatchObject({ from, to });
  expect(await sh(`git -C "$ORIGIN" show main:rfcs/${id}/README.md`)).toContain(`status: ${to}`);
  expect(await sh(`git -C "$ORIGIN" log -1 --format=%s main`)).toBe(`rfc(${id}): ${from} -> ${to}`);
}

describe("RfcPagesController lifecycle", () => {
  it("marks a draft RFC ready", async () => {
    await expectMoved("0001-draft", "draft", "active");
  });

  it("lands a move back on the tab it was posted from", async () => {
    const page = await controllerTestCase(RfcPagesController);
    await page.get("storyList", { params: { id: "0004-open" } });
    expect(page.response.body).toContain('name="tab" value="stories"');

    const { status, location } = await post("move", { id: "0003-postponed", status: "active", tab: "stories" });
    expect(status).toBe(303);
    expect(location).toMatch(/\/rfc\/0003-postponed\/stories$/);
  });

  it("renders a refusal posted from the Stories tab on the Stories tab", async () => {
    const { status, body } = await post("move", { id: "0006-closed", status: "active", tab: "stories" });
    expect(status).toBe(409);
    expect(body).toMatch(/name="tab"[^>]*value="stories"/);
    expect(body).toMatch(/class="tab active" href="[^"]*\/stories" aria-current="page"/);
  });

  it("moves an active RFC back to draft", async () => {
    await expectMoved("0002-active", "active", "draft");
  });

  it("postpones an RFC and makes a postponed one ready", async () => {
    await expectMoved("0003-postponed", "postponed", "active");
    await expectMoved("0003-postponed", "active", "postponed");
  });

  it("closes an RFC whose stories are all finished", async () => {
    await expectMoved("0005-finished", "active", "closed");
  });

  it("refuses to close an RFC with open stories", async () => {
    const { status, body } = await post("move", { id: "0004-open", status: "closed" });
    expect(status).toBe(422);
    expect(body).toContain(
      "RFC 0004-open still has 1 unfinished story (open-1) — close or rehome them first, or sunset the RFC.",
    );
    expect((await Rfc.find("0004-open")).status).toBe("active");
  });

  it("refuses a move the RFC's status does not offer", async () => {
    const { status, body } = await post("move", { id: "0006-closed", status: "active" });
    expect(status).toBe(409);
    expect(body).toContain("rfc 0006-closed is &quot;closed&quot;; cannot move it to &quot;active&quot;");
  });

  it("marks every draft story ready, all or nothing", async () => {
    const { status } = await post("readyDrafts", { id: "0007-drafts" });
    expect(status).toBe(303);
    expect((await Story.where({ rfc_id: "0007-drafts" }).pluck("status")).sort()).toEqual(["ready", "ready", "ready"]);

    const again = await post("readyDrafts", { id: "0007-drafts" });
    expect(again.status).toBe(409);
    expect(again.body).toContain("rfc 0007-drafts has no draft stories");
  });

  it("offers ringo's moves for the RFC's status, and none once it is closed", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("show", { params: { id: "0004-open" } });
    const body = tc.response.body;
    expect(body).toContain("Back to draft");
    expect(body).toContain("Postpone");
    expect(body).toContain("Close RFC");
    expect(body).not.toContain("Mark ready");
    expect(body).toContain("Close this RFC? Refused while any of its stories are unfinished — use Sunset for that.");

    const closed = await controllerTestCase(RfcPagesController);
    await closed.get("show", { params: { id: "0006-closed" } });
    expect(closed.response.body).not.toContain(">Lifecycle<");
    expect(closed.response.body).not.toContain("Spawn batch");
    expect(closed.response.body).not.toContain("Sunset RFC");
  });

  it("relays Spawn batch and Sunset to ringo, with ringo's payload and confirm text", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    await tc.get("show", { params: { id: "0004-open" } });
    const body = tc.response.body;
    expect(body).toContain('data-relay="spawnloop/rfc-batch-spawn"');
    expect(body).toContain('data-payload="{&quot;slug&quot;:&quot;0004-open&quot;}"');
    expect(body).toContain("Spawn one worker for the next batch of stories under 0004-open?");
    expect(body).toContain('data-relay="spawnloop/rfc-refine"');
    expect(body).toContain("&quot;mode&quot;:&quot;sunset&quot;");
    expect(body).toContain(
      "Sunset 0004-open? An agent will re-home its remaining stories and close the RFC unless work is still in flight.",
    );
  });

  it("offers no batch with nothing claimable, and no sunset unless the RFC is active", async () => {
    const finished = await controllerTestCase(RfcPagesController);
    await finished.get("show", { params: { id: "0016-quiet" } });
    expect(finished.response.body).not.toContain("Spawn batch");
    expect(finished.response.body).toContain("Sunset RFC");

    const parked = await controllerTestCase(RfcPagesController);
    await parked.get("show", { params: { id: "0003-postponed" } });
    expect(parked.response.body).not.toContain("Sunset RFC");
  });

  it("offers Refine stories with ringo's note and confirm text on any RFC", async () => {
    const parked = await controllerTestCase(RfcPagesController);
    await parked.get("show", { params: { id: "0003-postponed" } });
    const body = parked.response.body;
    expect(body).toContain("data-relay-note");
    expect(body).toContain("&quot;mode&quot;:&quot;refine&quot;");
    expect(body).toContain("Spawn an agent to groom every story under 0003-postponed?");
    expect(body).toContain("Refine stories");
  });

  it("writes a blank reason as no note", async () => {
    await post("move", { id: "0009-blank-reason", status: "active", reason: "   " });
    const event = await Event.where({ verb: "rfc-status", rfc_id: "0009-blank-reason" }).last();
    expect(JSON.parse(event!.detail!).note).toBeNull();
  });

  it("puts the file back when the commit fails", async () => {
    const hook = `${checkout}/.git/hooks/pre-commit`;
    await getFs().writeFile!(hook, "#!/bin/sh\nexit 1\n");
    await sh(`chmod +x "$CHECKOUT/.git/hooks/pre-commit"`);
    try {
      const { status, body } = await post("move", { id: "0010-hooked", status: "active" });
      expect(status).toBe(422);
      expect(body).toContain("rfc-status could not commit rfcs/0010-hooked/README.md");
    } finally {
      await sh(`rm "$CHECKOUT/.git/hooks/pre-commit"`);
    }
    expect(await sh(`git -C "$CHECKOUT" status --porcelain`)).toBe("");
    expect((await Rfc.find("0010-hooked")).status).toBe("draft");
  });

  it("closes a readied RFC whose stories are all finished, as ingest does", async () => {
    const { status } = await post("move", { id: "0008-finished-parked", status: "active" });
    expect(status).toBe(303);
    expect((await Rfc.find("0008-finished-parked")).status).toBe("closed");
  });

  it("refuses to edit a list-valued frontmatter key, and leaves the file alone", async () => {
    const { status, body } = await post("move", { id: "0011-listy", status: "active" });
    expect(status).toBe(422);
    expect(body).toContain("refusing to edit list-valued frontmatter key &quot;updated&quot; in rfcs/0011-listy/README.md");
    expect(await sh(`git -C "$CHECKOUT" status --porcelain`)).toBe("");
    expect((await Rfc.find("0011-listy")).status).toBe("draft");
  });

  it("makes two simultaneous moves one after the other", async () => {
    const [a, b] = await Promise.all([
      post("move", { id: "0013-together-a", status: "active" }),
      post("move", { id: "0014-together-b", status: "active" }),
    ]);
    expect([a.status, b.status]).toEqual([303, 303]);
    expect(await sh(`git -C "$ORIGIN" show main:rfcs/0013-together-a/README.md`)).toContain("status: active");
    expect(await sh(`git -C "$ORIGIN" show main:rfcs/0014-together-b/README.md`)).toContain("status: active");
    expect(await sh(`git -C "$CHECKOUT" status --porcelain`)).toBe("");
  });

  it("writes an authenticity token into each buttonTo form, and a POST carrying it lands", async () => {
    const tc = await controllerTestCase(RfcPagesController);
    const was = ApplicationController.allowForgeryProtection;
    const perForm = ApplicationController.perFormCsrfTokens;
    ApplicationController.allowForgeryProtection = true;
    // A per-form token is bound to the form's path, and `tc.post` here sees
    // `/rfc/:id`, not `/rfc/:id/status`. The Rails twin, an integration test,
    // covers the per-form path; this covers the token round trip.
    // Temporary: removed by trails story
    // `controller-test-case-request-path-ignores-the-routed-action` (RFC 0141, tasks#302).
    ApplicationController.perFormCsrfTokens = false;
    try {
      await tc.get("show", { params: { id: "0015-csrf" } });
      const token = /name="authenticity_token" value="([^"]+)"/.exec(String(tc.response.body))?.[1];
      expect(token).toBeTruthy();
      await expect(tc.post("move", { params: { id: "0015-csrf", status: "active" } })).rejects.toThrow(/CSRF token/);
      await tc.post("move", { params: { id: "0015-csrf", status: "active", authenticity_token: token! } });
      expect(tc.response.status).toBe(303);
    } finally {
      ApplicationController.allowForgeryProtection = was;
      ApplicationController.perFormCsrfTokens = perForm;
    }
    expect((await Rfc.find("0015-csrf")).status).toBe("active");
  });

  // Last: it leaves local main a commit ahead of a diverged origin.
  it("aborts a rebase that conflicts, so the next click is not refused", async () => {
    const other = `${checkout}-other`;
    await sh(
      `git clone -q "$ORIGIN" "${other}" && cd "${other}" && sed -i 's/^status: draft/status: postponed/' rfcs/0012-conflict/README.md && ` +
        `git -c user.name=t -c user.email=t@t commit -qam theirs && git push -q origin main`,
    );
    const { status } = await post("move", { id: "0012-conflict", status: "active" });
    expect(status).toBe(303);
    expect(await sh(`git -C "$CHECKOUT" rev-parse --abbrev-ref HEAD`)).toBe("main");
    expect(await sh(`git -C "$CHECKOUT" status --porcelain`)).toBe("");
  });
});

describe("RfcStatus, called directly", () => {
  it("rfcStatusMoves offers each status its moves, and a closed RFC none", () => {
    const moves = (status: string) => rfcStatusMoves(status).map((move) => move.to);
    expect(moves("draft")).toEqual(["active", "postponed", "closed"]);
    expect(moves("active")).toEqual(["draft", "postponed", "closed"]);
    expect(moves("postponed")).toEqual(["active", "draft", "closed"]);
    expect(moves("closed")).toEqual([]);
    expect(moves("superseded")).toEqual([]);
    expect(moves("backlog")).toEqual([]);
  });

  it("rfcStatusSet moves the row and commits the frontmatter", async () => {
    // The commit, not the push: an earlier test leaves origin diverged, and a
    // push that fails is a warning on the line, not a failed move.
    expect(await rfcStatusSet("0017-direct", "active")).toMatch(/^rfc 0017-direct: draft -> active/);
    expect((await Rfc.find("0017-direct")).status).toBe("active");
    expect(await sh(`git -C "$CHECKOUT" show HEAD:rfcs/0017-direct/README.md`)).toContain("status: active");
    expect(await sh(`git -C "$CHECKOUT" log -1 --format=%s`)).toBe("rfc(0017-direct): draft -> active");
  });

  it("rfcStatusSet refuses an unknown status and an unknown RFC", async () => {
    await expect(rfcStatusSet("0017-direct", "shipped")).rejects.toThrow('unknown RFC status "shipped"');
    await expect(rfcStatusSet("9999-none", "active")).rejects.toThrow('no such RFC "9999-none"');
  });

  it("rfcReadyDrafts readies every draft story, then has none left to ready", async () => {
    expect((await rfcReadyDrafts("0018-direct-drafts")).sort()).toEqual(["status ready: dd-1", "status ready: dd-2"]);
    expect(await Story.where({ rfc_id: "0018-direct-drafts" }).pluck("status")).toEqual(["ready", "ready"]);
    await expect(rfcReadyDrafts("0018-direct-drafts")).rejects.toThrow("rfc 0018-direct-drafts has no draft stories");
    await expect(rfcReadyDrafts("9999-none")).rejects.toThrow('no such RFC "9999-none"');
  });
});
