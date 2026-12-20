/**
 * One writer at a time on the tasks checkout, across every trailmap process.
 *
 * Two layers. The in-process promise chain queues same-process callers
 * without touching the file lock. The `flock(1)` on
 * `<git common dir>/trailmap-checkout.lock` then serializes the web process
 * against the `worker` process (TasksSyncJob, the CLI runs). flock is held by
 * a child that blocks on its stdin, so the lock lives exactly as long as
 * `work`, and a crashed process drops it with its file descriptor: no stale
 * lock file to clean up.
 */
import { Open3 } from "@blazetrails/ruby-compat";

export const CHECKOUT_LOCK_TIMEOUT_SECONDS = 300;

const checkoutLocks = new Map<string, Promise<unknown>>();

/** Run `work` after every earlier holder of the checkout's lock, in any process, has finished. */
export async function withCheckoutLock<T>(
  dir: string,
  work: () => Promise<T>,
  timeoutSeconds = CHECKOUT_LOCK_TIMEOUT_SECONDS,
): Promise<T> {
  const previous = checkoutLocks.get(dir) ?? Promise.resolve();
  const run = previous.catch(() => null).then(() => withFileLock(dir, work, timeoutSeconds));
  checkoutLocks.set(dir, run);
  try {
    return await run;
  } finally {
    if (checkoutLocks.get(dir) === run) checkoutLocks.delete(dir);
  }
}

export async function checkoutLockPath(dir: string): Promise<string> {
  const [out, , status] = await Open3.capture3("git", "-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!status.isSuccess()) throw new Error(`${dir} is not a git checkout`);
  return `${String(out).trim()}/trailmap-checkout.lock`;
}

async function withFileLock<T>(dir: string, work: () => Promise<T>, timeoutSeconds: number): Promise<T> {
  const lock = await checkoutLockPath(dir);
  return Open3.popen3(
    "flock", "-w", String(timeoutSeconds), lock, "sh", "-c", "echo locked; exec cat >/dev/null",
    async (stdin, stdout) => {
      const line = await stdout.getsAsync();
      if (line?.trim() !== "locked") {
        throw new Error(`timed out after ${timeoutSeconds}s waiting for the checkout lock ${lock}`);
      }
      try {
        return await work();
      } finally {
        stdin.close();
      }
    },
  );
}

/** The constant Zeitwerk expects of this file, bundling the named exports. */
export const CheckoutLock = { withCheckoutLock, checkoutLockPath };
