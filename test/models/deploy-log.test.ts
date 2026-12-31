import { afterEach, describe, expect, it, vi } from "vitest";
import { Trails } from "@blazetrails/trailties";
import "../../config/application.ts";
import { deployLogName, deployLogsDir, deployScreen, readDeployLog, readDeployLogBytes, readsDeployLogLocally } from "../../app/models/deploy-log.ts";
import { DeploysHelper } from "../../app/helpers/deploys-helper.ts";
import * as ringoCore from "../../lib/ringo-core.ts";

const mount = (dir: string | undefined) => {
  Trails.application!.config.x.deploys.logsDir = dir;
};

afterEach(() => {
  vi.restoreAllMocks();
  mount(undefined);
});

describe("DeployLog", () => {
  it("deployLogsDir trims the mount and its trailing slash, and is empty unset", () => {
    expect(deployLogsDir()).toBe("");
    mount(" test/fixtures/deploy-logs/ ");
    expect(deployLogsDir()).toBe("test/fixtures/deploy-logs");
  });

  it("deployLogName keeps the base of the host path ringo recorded", () => {
    expect(deployLogName("/home/dean/.btwhooks/data/sessions/panes/12-1.log")).toBe("12-1.log");
  });

  it("readsDeployLogLocally needs a mount and a bare file name", () => {
    expect(readsDeployLogLocally("pane-12.log")).toBe(false);
    mount("test/fixtures/deploy-logs");
    expect(readsDeployLogLocally("pane-12.log")).toBe(true);
    expect(readsDeployLogLocally("..")).toBe(false);
  });

  it("readDeployLog reads raw, then gzipped, then names the missing path", async () => {
    mount("test/fixtures/deploy-logs");
    expect(await readDeployLog("pane-12.log")).toBe("-----> Building trailmap\n");
    expect(await readDeployLog("pane-13.log")).toBe("=====> Application deployed\n");
    expect(await readDeployLog("pane-99.log")).toBe(
      "(pane log unreadable: test/fixtures/deploy-logs/pane-99.log: no such file or directory)",
    );
  });

  it("readDeployLogBytes returns the capture undecoded, raw or gzipped", async () => {
    mount("test/fixtures/deploy-logs");
    expect(new TextDecoder().decode(await readDeployLogBytes("pane-12.log"))).toBe("-----> Building trailmap\n");
    expect(new TextDecoder().decode(await readDeployLogBytes("pane-13.log"))).toBe("=====> Application deployed\n");
  });

  it("deployScreen replays only the tail, within the rows asked for", async () => {
    const bytes = new TextEncoder().encode("HEAD\nmiddle\nTAIL\n");
    const screen = await deployScreen(bytes, 5, 100);
    expect(screen).toEqual({ html: "TAIL\n" });
  });

  it("deployScreen answers an emulator failure as a problem, not a throw", async () => {
    vi.spyOn(ringoCore, "renderPaneLog").mockRejectedValue(new Error("ringo core pane exited 2: bad capture"));
    expect(await deployScreen(new Uint8Array([0x61]), 100, 100)).toEqual({
      problem: "log not rendered: ringo core pane exited 2: bad capture",
    });
  });

  it("deployLogPath names the run alone, never a file", () => {
    expect(DeploysHelper.deployLogPath({ id: "a b" })).toBe("/deploys/log?id=a%20b");
  });
});
