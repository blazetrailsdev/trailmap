import { describe, expect, it } from "vitest";
import { Dir, Open3, getFs } from "@blazetrails/ruby-compat";
import { checkoutLockPath, withCheckoutLock } from "../../app/models/checkout-lock.ts";

async function checkout(): Promise<string> {
  const dir = `${Dir.mktmpdir("checkout-lock")}/tasks`;
  const [out, status] = await Open3.capture2e({ DIR: dir }, `git init -q -b main "$DIR"`);
  if (!status.isSuccess()) throw new Error(out);
  return dir;
}

describe("withCheckoutLock", () => {
  it("locks a file in the checkout's git common dir", async () => {
    const dir = await checkout();
    expect(await checkoutLockPath(dir)).toBe(`${dir}/.git/trailmap-checkout.lock`);
  });

  it("makes a second process wait for the first instead of interleaving", async () => {
    const dir = await checkout();
    const log = `${dir}/../lock.log`;
    await getFs().writeFile!(log, "");
    const holder = "test/support/checkout-lock-holder.ts";
    const runs = await Promise.all(
      ["a", "b"].map((name) => Open3.capture3("node_modules/.bin/tsx", holder, dir, log, name)),
    );
    for (const [, err, status] of runs) expect(status.isSuccess(), err).toBe(true);
    const lines = (await getFs().readFile!(log, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]!.slice(6)).toBe(lines[1]!.slice(4));
    expect(lines[2]!.slice(6)).toBe(lines[3]!.slice(4));
    expect([lines[0], lines[2]].sort()).toEqual(["start a", "start b"]);
  }, 30_000);

  it("queues same-process callers in order", async () => {
    const dir = await checkout();
    const seen: string[] = [];
    const slow = withCheckoutLock(dir, async () => {
      seen.push("slow start");
      await new Promise((resolve) => setTimeout(resolve, 100));
      seen.push("slow end");
    });
    const fast = withCheckoutLock(dir, async () => void seen.push("fast"));
    await Promise.all([slow, fast]);
    expect(seen).toEqual(["slow start", "slow end", "fast"]);
  });

  it("reports a lock file it cannot open as that, not as a timeout", async () => {
    const dir = await checkout();
    const lock = await checkoutLockPath(dir);
    await getFs().writeFile!(lock, "");
    await Open3.capture2e({ L: lock }, `chmod 000 "$L"`);
    await expect(withCheckoutLock(dir, async () => "ran", 1)).rejects.toThrow(/could not take the checkout lock/);
  });

  it("keeps queueing behind a holder after a waiter times out", async () => {
    const dir = await checkout();
    const seen: string[] = [];
    let release!: () => void;
    const holder = withCheckoutLock(dir, () => new Promise<void>((resolve) => (release = resolve)).then(() => void seen.push("holder")));
    await expect(withCheckoutLock(dir, async () => void seen.push("impatient"), 1)).rejects.toThrow(/timed out/);
    const next = withCheckoutLock(dir, async () => void seen.push("next"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toEqual([]);
    release();
    await Promise.all([holder, next]);
    expect(seen).toEqual(["holder", "next"]);
  }, 15_000);

  it("gives up after its timeout while another process holds the lock", async () => {
    const dir = await checkout();
    const lock = await checkoutLockPath(dir);
    await Open3.popen3("flock", lock, "sh", "-c", "echo held; exec cat >/dev/null", async (stdin, stdout) => {
      await stdout.getsAsync();
      try {
        await expect(withCheckoutLock(dir, async () => "ran", 1)).rejects.toThrow(/timed out after 1s/);
      } finally {
        stdin.close();
      }
    });
    expect(await withCheckoutLock(dir, async () => "ran", 1)).toBe("ran");
  }, 15_000);
});
