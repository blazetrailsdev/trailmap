import { SolidQueue } from "@blazetrails/solid-queue";
import { Trails } from "@blazetrails/trailties";
import { env, setEnv } from "@blazetrails/ruby-compat";
import { afterEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(),
  levels: [] as string[],
}));

vi.mock("@sentry/node", () => ({
  init: sentry.init,
  captureException: sentry.captureException,
  flush: sentry.flush,
  withScope: (callback: (scope: unknown) => void) =>
    callback({
      setLevel: (level: string) => sentry.levels.push(level),
      setTag: () => {},
      setContext: () => {},
    }),
}));

const saved = { SENTRY_DSN: env.SENTRY_DSN, GIT_REV: env.GIT_REV };

/** Loads the initializer afresh under the given environment, returning what it subscribed. */
async function runInitializer(dsn: string | undefined, gitRev?: string) {
  setEnv("SENTRY_DSN", dsn);
  setEnv("GIT_REV", gitRev);
  const subscribe = vi.spyOn(Trails.error, "subscribe");
  vi.resetModules();
  await import("../../config/initializers/error-reporting.ts");
  const subscribers = subscribe.mock.calls.map(([subscriber]) => subscriber);
  subscribe.mockRestore();
  return subscribers;
}

describe("error-reporting initializer", () => {
  afterEach(() => {
    setEnv("SENTRY_DSN", saved.SENTRY_DSN);
    setEnv("GIT_REV", saved.GIT_REV);
    sentry.init.mockReset();
    sentry.captureException.mockReset();
    sentry.levels.length = 0;
  });

  it("flushes Sentry when a worker exits, and only with SENTRY_DSN", async () => {
    const onWorkerExit = vi.spyOn(SolidQueue, "onWorkerExit").mockImplementation(() => {});
    try {
      await runInitializer(undefined);
      expect(onWorkerExit).not.toHaveBeenCalled();
      const subscribers = await runInitializer("http://key@bugsink.web:8000/1");
      for (const subscriber of subscribers) Trails.error.unsubscribe(subscriber as never);
      expect(onWorkerExit).toHaveBeenCalledTimes(1);
      onWorkerExit.mock.calls[0]![0]();
      expect(sentry.flush).toHaveBeenCalledWith(2000);
    } finally {
      onWorkerExit.mockRestore();
    }
  });

  it("sends nothing without SENTRY_DSN", async () => {
    expect(await runInitializer(undefined)).toEqual([]);
    expect(await runInitializer("")).toEqual([]);
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it("starts Sentry with the DSN when SENTRY_DSN is set", async () => {
    const subscribers = await runInitializer(
      "http://key@bugsink.web:8000/1",
      "abc123",
    );
    try {
      expect(sentry.init).toHaveBeenCalledTimes(1);
      expect(sentry.init.mock.calls[0]![0]).toMatchObject({
        dsn: "http://key@bugsink.web:8000/1",
        environment: String(Trails.env),
        release: "abc123",
      });
      // @blazetrails/trailties is an external dependency, so resetModules does not re-instantiate it: the
      // spy saw the initializer's subscribe, and the report below reaches the subscriber it registered.
      expect(subscribers).toHaveLength(1);

      const error = new Error("boom");
      Trails.error.report(error, { handled: true, severity: "warning" });
      expect(sentry.captureException).toHaveBeenCalledWith(error);
      expect(sentry.levels).toEqual(["warning"]);
    } finally {
      for (const subscriber of subscribers)
        Trails.error.unsubscribe(subscriber as never);
    }
  });
});
