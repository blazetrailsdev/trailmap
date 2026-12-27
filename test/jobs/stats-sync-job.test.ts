import { getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const syncLatest = vi.hoisted(() => vi.fn());
const takeSummarylessArtifacts = vi.hoisted(() => vi.fn());
const takeUnreadStats = vi.hoisted(() => vi.fn());
const SyncDeadlineExceededError = vi.hoisted(() => class SyncDeadlineExceededError extends Error {});
vi.mock("../../lib/stats-sync/sync.ts", () => ({
  syncLatest,
  takeSummarylessArtifacts,
  takeUnreadStats,
  SyncDeadlineExceededError,
  currentStage: () => "Syncing job logs",
}));
const packagesMissingCompareData = vi.hoisted(() => vi.fn());
vi.mock("../../lib/stats-sync/missing-compare-data.ts", () => ({ packagesMissingCompareData }));

import { constantize } from "@blazetrails/activesupport";
import { env } from "@blazetrails/ruby-compat";
import { LOG_TRIM_BYTES, RUN_DEADLINE_MINUTES, StatsSyncJob, trimLog } from "../../app/jobs/stats-sync-job.ts";
import { ApplicationMailer } from "../../app/mailers/application-mailer.ts";

describe("StatsSyncJob", () => {
  let dir: string;
  let log: string;
  const writable = env as Record<string, string | undefined>;
  const read = () => getFs().readFileSync(log, "utf8");
  const priorFailedRuns = (n: number) => {
    for (let i = 0; i < n; i++) {
      getFs().appendFileSync(log, `=== x ===\nboom\n[cron-wrapper] stats sync failed at stage "s" (execution 1): boom\n`);
    }
  };

  beforeEach(() => {
    dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "stats-sync-job-"));
    log = getPath().join(dir, "sync.log");
    writable["STATS_SYNC_LOG"] = log;
    writable["STATS_SYNC_DB"] = getPath().join(dir, "stats.db");
    syncLatest.mockReset();
    takeSummarylessArtifacts.mockReset().mockReturnValue([]);
    takeUnreadStats.mockReset().mockReturnValue([]);
    packagesMissingCompareData.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    delete writable["EMAIL"];
    delete writable["STATS_SYNC_LOG"];
    delete writable["STATS_SYNC_DB"];
    getFs().rmSync(dir, { recursive: true, force: true });
  });

  it("closes a good run with the ok verdict", async () => {
    await new StatsSyncJob().perform();
    expect(syncLatest).toHaveBeenCalledOnce();
    expect(read()).toMatch(/^=== \S+ ===\n\[cron-wrapper\] ok\n$/);
  });

  it("mails EMAIL the packages a good run left with no compare data", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    packagesMissingCompareData.mockResolvedValue([{ package: "rack-test", missing: ["api"] }]);
    await new StatsSyncJob().perform();
    expect(read()).toContain("[cron-wrapper] missing compare data: rack-test (api)\n");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    const mail = ApplicationMailer.deliveries[0]!;
    expect(String(mail.subject())).toBe("[stats-sync] 1 package has no compare data");
    expect(String(mail.body())).toContain("rack-test: no api rows");
  });

  it("mails EMAIL the summary-less artifacts a run recorded, even when the run fails", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    takeSummarylessArtifacts.mockReturnValue([{ sha: "abc", prNumber: 11029, entries: ["coverage", "packages"] }]);
    syncLatest.mockRejectedValue(new Error("no such table: x"));
    await expect(new StatsSyncJob().perform()).rejects.toThrow("no such table");
    expect(read()).toContain("[cron-wrapper] no package summary: PR #11029 (abc)\n");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    const mail = ApplicationMailer.deliveries[0]!;
    expect(String(mail.subject())).toBe("[stats-sync] 1 parity-outputs artifact has no package summary");
    expect(String(mail.body())).toContain("PR #11029 (abc): coverage, packages");
  });

  it("sends no summary-less artifact mail when a run recorded none", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    await new StatsSyncJob().perform();
    expect(takeSummarylessArtifacts).toHaveBeenCalledOnce();
    expect(ApplicationMailer.deliveries).toHaveLength(0);
  });

  it("mails EMAIL the commits a run left with no compare stats, and nothing when a later run hands none over", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    takeUnreadStats.mockReturnValueOnce([
      { sha: "abc", prNumber: 11883, problem: "parity-stats.v1.json: unknown version 2" },
    ]);
    await new StatsSyncJob().perform();
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    const mail = ApplicationMailer.deliveries[0]!;
    expect(String(mail.subject())).toBe("[stats-sync] 1 commit has no compare stats");
    expect(String(mail.body())).toContain("PR #11883 (abc): parity-stats.v1.json: unknown version 2");
    await new StatsSyncJob().perform();
    expect(takeUnreadStats).toHaveBeenCalledTimes(2);
    expect(ApplicationMailer.deliveries).toHaveLength(1);
  });

  it("notes an unread-stats mail it could not send, without failing the run", async () => {
    writable["EMAIL"] = "ops@example.com";
    const addDeliveryMethod = ApplicationMailer.addDeliveryMethod as (name: string, klass: unknown) => void;
    addDeliveryMethod.call(ApplicationMailer, "refused", class {
      deliverBang(): never {
        throw new Error("connection refused");
      }
    });
    ApplicationMailer.deliveryMethod = "refused";
    takeUnreadStats.mockReturnValue([{ sha: "abc", prNumber: 11883, problem: "gone" }]);
    await new StatsSyncJob().perform();
    ApplicationMailer.deliveryMethod = "test";
    expect(read()).toContain("[cron-wrapper] unread-stats email to ops@example.com could not be sent: connection refused\n");
    expect(read()).toContain("[cron-wrapper] ok\n");
  });

  it("logs a failed missing-data check without failing a good run", async () => {
    packagesMissingCompareData.mockRejectedValue(new Error("no such table: package_meta"));
    await new StatsSyncJob().perform();
    expect(read()).toContain("[cron-wrapper] ok\n[cron-wrapper] missing-data check failed: no such table: package_meta\n");
  });

  it("writes its run header in whole seconds, as the wrapper did", async () => {
    await new StatsSyncJob().perform();
    expect(read()).toMatch(/^=== \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z ===\n/);
  });

  it("gives the sync a deadline below the lock's 2 hours", async () => {
    await new StatsSyncJob().perform();
    expect(syncLatest).toHaveBeenCalledWith({ deadlineMinutes: RUN_DEADLINE_MINUTES });
    expect(RUN_DEADLINE_MINUTES).toBeLessThan(120);
  });

  it("fails a run that passes its deadline with its own verdict, and does not retry it", async () => {
    syncLatest.mockRejectedValue(new SyncDeadlineExceededError("Stopping: the run passed its 100-minute deadline"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("deadline");
    expect(read()).toContain(
      `[cron-wrapper] stats sync failed at stage "Syncing job logs" (execution 1): deadline of ${RUN_DEADLINE_MINUTES} min exceeded\n`,
    );
  });

  it("trims runs older than two weeks once the log passes its size limit, cutting on a run header", async () => {
    const now = Date.parse("2026-11-16T12:00:00Z");
    const pad = "x".repeat(LOG_TRIM_BYTES);
    getFs().writeFileSync(
      log,
      `=== 2026-10-01T00:00:00Z ===\n${pad}\n[cron-wrapper] ok\n=== 2026-11-10T00:00:00Z ===\n[cron-wrapper] ok\n`,
    );
    await trimLog(log, now);
    expect(read()).toBe("=== 2026-11-10T00:00:00Z ===\n[cron-wrapper] ok\n");
  });

  it("keeps the last run when every run is older than two weeks", async () => {
    const pad = "x".repeat(LOG_TRIM_BYTES);
    getFs().writeFileSync(log, `=== 2026-10-01T00:00:00Z ===\n${pad}\n=== 2026-10-02T00:00:00Z ===\n[cron-wrapper] ok\n`);
    await trimLog(log, Date.parse("2026-11-16T12:00:00Z"));
    expect(read()).toBe("=== 2026-10-02T00:00:00Z ===\n[cron-wrapper] ok\n");
  });

  it("leaves a log under its size limit alone", async () => {
    getFs().writeFileSync(log, "=== 2020-01-01T00:00:00Z ===\n[cron-wrapper] ok\n");
    await trimLog(log);
    expect(read()).toBe("=== 2020-01-01T00:00:00Z ===\n[cron-wrapper] ok\n");
  });

  it("names the stage and error in a failed verdict and rethrows", async () => {
    syncLatest.mockRejectedValue(new Error("no such table: x\nstack"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(read()).toMatch(
      /\[cron-wrapper\] stats sync failed at stage "Syncing job logs" \(execution 1\): no such table: x\n/,
    );
  });

  it("mails EMAIL the stage, error and log tail when a run fails for good", async () => {
    priorFailedRuns(2);
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockRejectedValue(new Error("no such table: x\nstack"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    const mail = ApplicationMailer.deliveries[0]!;
    expect([...(mail.to() as string[])]).toEqual(["ops@example.com"]);
    expect(String(mail.subject())).toBe("[trailmap] StatsSyncJob failed: Error: no such table: x");
    expect(String(mail.body())).toContain("Stage: Syncing job logs");
    expect(String(mail.body())).toContain('[cron-wrapper] stats sync failed at stage "Syncing job logs"');
  });

  it("still mails the stage when the log tail cannot be read", async () => {
    priorFailedRuns(2);
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockImplementation(async () => {
      writable["STATS_SYNC_LOG"] = getPath().join(dir, "gone", "sync.log");
      throw new Error("no such table: x");
    });
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    const body = String(ApplicationMailer.deliveries[0]!.body());
    expect(body).toContain("Stage: Syncing job logs");
    expect(body).toContain("(the log could not be read:");
  });

  it("names the stage when a retried run, a fresh instance, runs out of attempts", async () => {
    priorFailedRuns(2);
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockRejectedValue(new Error("API rate limit exceeded"));
    const first = new StatsSyncJob() as unknown as {
      performNow(): Promise<unknown>;
      retryJob(options: unknown): Promise<void>;
      serialize(): Record<string, unknown>;
    };
    vi.spyOn(first, "retryJob").mockResolvedValue();
    await first.performNow();
    const payload = { ...first.serialize(), executions: 1 };
    await expect(StatsSyncJob.execute(payload as never)).rejects.toThrow("API rate limit exceeded");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    expect(String(ApplicationMailer.deliveries[0]!.body())).toContain("Stage: Syncing job logs");
  });

  it("notes in the log that no alert was sent when EMAIL is not set", async () => {
    priorFailedRuns(2);
    syncLatest.mockRejectedValue(new Error("no such table: x"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(read()).toContain("[cron-wrapper] no alert email sent: EMAIL is not set\n");
  });

  it("notes an alert it could not send without masking the sync's error", async () => {
    priorFailedRuns(2);
    writable["EMAIL"] = "ops@example.com";
    const addDeliveryMethod = ApplicationMailer.addDeliveryMethod as (name: string, klass: unknown) => void;
    addDeliveryMethod.call(ApplicationMailer, "refused", class {
      deliverBang(): never {
        throw new Error("connection refused");
      }
    });
    ApplicationMailer.deliveryMethod = "refused";
    syncLatest.mockRejectedValue(new Error("no such table: x"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(read()).toContain("[cron-wrapper] alert email to ops@example.com could not be sent: connection refused\n");
    ApplicationMailer.deliveryMethod = "test";
  });

  it("mails when a rate limit outlives its last retry", async () => {
    priorFailedRuns(2);
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockRejectedValue(new Error("API rate limit exceeded"));
    const job = new StatsSyncJob() as unknown as {
      performNow(): Promise<unknown>;
      retryJob(options: unknown): Promise<void>;
    };
    vi.spyOn(job, "retryJob").mockResolvedValue();
    await job.performNow();
    expect(ApplicationMailer.deliveries).toHaveLength(0);
    await expect(job.performNow()).rejects.toThrow("API rate limit exceeded");
    expect(read()).toContain('stats sync failed at stage "Syncing job logs" (execution 2)');
    expect(ApplicationMailer.deliveries).toHaveLength(1);
    expect(String(ApplicationMailer.deliveries[0]!.subject())).toBe(
      "[trailmap] StatsSyncJob failed: RateLimitedSync: API rate limit exceeded",
    );
  });

  it("sends no alert while a retry is still due", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockRejectedValue(new Error("API rate limit exceeded"));
    await expect(new StatsSyncJob().perform()).rejects.toThrow();
    expect(ApplicationMailer.deliveries).toHaveLength(0);
  });

  it("raises the retried class for a rate limit", async () => {
    syncLatest.mockRejectedValue(new Error("API rate limit exceeded"));
    await expect(new StatsSyncJob().perform()).rejects.toThrow(
      expect.objectContaining({ constructor: expect.objectContaining({ name: "RateLimitedSync" }) }),
    );
  });

  it("reports a gap wider than 3 hours without the word failed", async () => {
    const previous = new Date(Date.now() - 30 * 3_600_000).toISOString();
    getFs().appendFileSync(log, `=== ${previous} ===\n`);
    await new StatsSyncJob().perform();
    expect(read()).toMatch(/\[cron-wrapper\] stale: previous run was 30h ago/);
    expect(read()).not.toMatch(/fail/);
  });

  it("never runs two syncs at once", () => {
    const job = new StatsSyncJob() as unknown as { concurrencyKey(): string };
    expect(job.concurrencyKey()).toContain("stats_sync");
  });

  it("holds the concurrency lock for 2 hours", () => {
    const klass = StatsSyncJob as unknown as { concurrencyDuration: { toI(): number } };
    expect(klass.concurrencyDuration.toI()).toBe(2 * 3600);
  });

  it("discards an hourly run that overlaps a running one", () => {
    expect(StatsSyncJob.concurrencyOnConflict).toBe("discard");
  });

  it("drops the overlapping run rather than blocking it behind the running one", async () => {
    // solid_queue's own conflict handler, on a job row of this class: `discard`
    // destroys the row, `block` would park it as a blocked execution.
    const { Job } = await import("@blazetrails/solid-queue");
    // `handleConcurrencyConflict` and `block` are the ConcurrencyControls
    // mixin's (@internal), which the `Job` type does not carry.
    const job = Object.create(Job.prototype) as {
      jobClass(): unknown;
      destroy(): Promise<unknown>;
      block(): Promise<unknown>;
      handleConcurrencyConflict(): Promise<unknown>;
    };
    vi.spyOn(job, "jobClass").mockReturnValue(StatsSyncJob);
    const destroy = vi.spyOn(job, "destroy").mockResolvedValue(job);
    const block = vi.spyOn(job, "block").mockResolvedValue(true);

    await job.handleConcurrencyConflict();

    expect(destroy).toHaveBeenCalledOnce();
    expect(block).not.toHaveBeenCalled();
  });

  it("does not report the gap between two hourly runs", async () => {
    getFs().appendFileSync(log, `=== ${new Date(Date.now() - 3_600_000).toISOString()} ===\n[cron-wrapper] ok\n`);
    await new StatsSyncJob().perform();
    expect(read()).not.toContain("stale");
  });

  it("mails only from the third failed run in a row", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockRejectedValue(new Error("no such table: x"));
    for (let run = 0; run < 2; run++) {
      const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
      await expect(job.performNow()).rejects.toThrow("no such table");
    }
    expect(ApplicationMailer.deliveries).toHaveLength(0);
    expect(read()).toContain("[cron-wrapper] no alert email sent: 2 failed run(s) in a row, mailing at 3\n");
    const third = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(third.performNow()).rejects.toThrow("no such table");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
  });

  it("mails once per outage, not again on the fourth failed run", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    priorFailedRuns(3);
    syncLatest.mockRejectedValue(new Error("no such table: x"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(ApplicationMailer.deliveries).toHaveLength(0);
    expect(read()).toContain("[cron-wrapper] no alert email sent: 4 failed runs in a row, mailed at 3\n");
  });

  it("counts a failure before the sync started toward the mail", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    delete writable["STATS_SYNC_DB"];
    for (let run = 0; run < 3; run++) {
      const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
      await expect(job.performNow()).rejects.toThrow("STATS_SYNC_DB must be set");
    }
    expect(read()).toContain("[cron-wrapper] stats sync failed before the sync started: STATS_SYNC_DB must be set");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
  });

  it("mails every failure when STATS_SYNC_LOG is not set", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    delete writable["STATS_SYNC_LOG"];
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("STATS_SYNC_LOG must be set");
    expect(ApplicationMailer.deliveries).toHaveLength(1);
  });

  it("reads only the log's tail, however long the log grows", async () => {
    getFs().appendFileSync(log, `=== 2020-01-01T00:00:00Z ===\n${"x".repeat(200 * 1024)}\n`);
    getFs().appendFileSync(log, `=== ${new Date(Date.now() - 3_600_000).toISOString()} ===\n[cron-wrapper] ok\n`);
    const readFileSync = vi.spyOn(getFs(), "readFileSync");
    await new StatsSyncJob().perform();
    expect(readFileSync).not.toHaveBeenCalledWith(log, expect.anything());
    readFileSync.mockRestore();
    expect(read()).not.toContain("stale");
  });

  it("still mails on the third failed run when each run writes more than 64 KiB", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    syncLatest.mockImplementation(async () => {
      getFs().appendFileSync(log, `[gh] failed: ${"x".repeat(70 * 1024)}\n`);
      throw new Error("no such table: x");
    });
    for (let run = 0; run < 3; run++) {
      const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
      await expect(job.performNow()).rejects.toThrow("no such table");
    }
    expect(ApplicationMailer.deliveries).toHaveLength(1);
  });

  it("finds the previous run header behind more than 64 KiB of output", async () => {
    const previous = new Date(Date.now() - 5 * 3_600_000).toISOString();
    getFs().appendFileSync(log, `=== ${previous} ===\n${"x".repeat(100 * 1024)}\n`);
    await new StatsSyncJob().perform();
    expect(read()).toMatch(/\[cron-wrapper\] stale: previous run was 5h ago/);
  });

  it("counts failed runs only since the last good one", async () => {
    writable["EMAIL"] = "ops@example.com";
    ApplicationMailer.deliveryMethod = "test";
    ApplicationMailer.deliveries.length = 0;
    priorFailedRuns(2);
    getFs().appendFileSync(log, "=== y ===\n[cron-wrapper] ok\n");
    syncLatest.mockRejectedValue(new Error("no such table: x"));
    const job = new StatsSyncJob() as unknown as { performNow(): Promise<unknown> };
    await expect(job.performNow()).rejects.toThrow("no such table");
    expect(ApplicationMailer.deliveries).toHaveLength(0);
  });

  it("retries a transient GitHub error once, after 5 minutes, so it ends before the next hourly run", async () => {
    syncLatest.mockRejectedValue(new Error("502 Bad Gateway"));
    const job = new StatsSyncJob() as unknown as {
      performNow(): Promise<unknown>;
      retryJob(options: { wait: unknown }): Promise<void>;
    };
    const retryJob = vi.spyOn(job, "retryJob").mockResolvedValue();
    await job.performNow();
    expect(retryJob).toHaveBeenCalledOnce();
    const wait = Number(retryJob.mock.calls[0]![0].wait);
    expect(wait).toBeGreaterThanOrEqual(300);
    expect(wait).toBeLessThan(600);
    expect(read()).toContain("(execution 1 of 2)");
  });

  it("retries a rate limit once, after 120 seconds, without a failed verdict", async () => {
    syncLatest.mockRejectedValue(new Error("API rate limit exceeded"));
    const job = new StatsSyncJob() as unknown as {
      executions: number;
      performNow(): Promise<unknown>;
      retryJob(options: { wait: unknown }): Promise<void>;
    };
    const retryJob = vi.spyOn(job, "retryJob").mockResolvedValue();
    await job.performNow();
    expect(retryJob).toHaveBeenCalledOnce();
    const wait = retryJob.mock.calls[0]![0].wait as number;
    expect(Number(wait)).toBeGreaterThanOrEqual(120);
    expect(read()).toContain("[cron-wrapper] retrying");
    expect(read()).not.toContain("[cron-wrapper] stats sync failed");
  });

  it("is what config/recurring.yml schedules, by a registered name", () => {
    const config = getFs().readFileSync("config/recurring.yml", "utf8");
    expect(config).toContain("class: StatsSyncJob");
    expect(constantize("StatsSyncJob")).toBe(StatsSyncJob);
  });

  it("refuses to run without its database", async () => {
    delete writable["STATS_SYNC_DB"];
    await expect(new StatsSyncJob().perform()).rejects.toThrow("STATS_SYNC_DB must be set");
  });
});
