/**
 * One writer at a time on the tasks checkout, across every trailmap process.
 *
 * Two layers. The in-process promise chain queues same-process callers
 * without spinning on the file lock. The `flock(1)` on
 * `<git common dir>/trailmap-checkout.lock` then serializes the web process
 * against the `worker` process (TasksSyncJob, the CLI runs). flock is held by
 * a child that blocks on its stdin, so the lock lives exactly as long as
 * `work`, and a crashed process drops it with its file descriptor: no stale
 * lock file to clean up.
 *
 * The timeout is one deadline from the call, covering the wait in the chain
 * and the wait on the file. A failure to lock is a `VerbExit`, so a page
 * shows it as a refusal and the API answers it as `{ ok, error, exit_code }`.
 */
import { Open3 } from "@blazetrails/ruby-compat";
import { VerbExit } from "./verb-exit.ts";

export const CHECKOUT_LOCK_TIMEOUT_SECONDS = 300;
/** flock's exit status on a timed-out wait (`-E`), apart from its own errors (1). */
const FLOCK_TIMED_OUT = 75;

const checkoutLocks = new Map<string, Promise<unknown>>();

/** Run `work` after every earlier holder of the checkout's lock, in any process, has finished. */
export async function withCheckoutLock<T>(
  dir: string,
  work: () => Promise<T>,
  timeoutSeconds = CHECKOUT_LOCK_TIMEOUT_SECONDS,
): Promise<T> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  const previous = checkoutLocks.get(dir) ?? Promise.resolve();
  const run = waitFor(previous, deadline, timeoutSeconds).then(() => withFileLock(dir, work, deadline, timeoutSeconds));
  // The tail settles only once the earlier holder AND this caller have, so a
  // caller that timed out waiting does not let the next one jump the queue.
  const tail = Promise.allSettled([previous, run]);
  checkoutLocks.set(dir, tail);
  tail.then(
    () => {
      if (checkoutLocks.get(dir) === tail) checkoutLocks.delete(dir);
    },
    () => null,
  );
  return run;
}

export async function checkoutLockPath(dir: string): Promise<string> {
  const [out, err, status] = await Open3.capture3("git", "-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!status.isSuccess()) throw new VerbExit(1, `${dir} is not a git checkout: ${String(err).trim()}`);
  return `${String(out).trim()}/trailmap-checkout.lock`;
}

function timedOut(timeoutSeconds: number, lock: string): VerbExit {
  return new VerbExit(1, `timed out after ${timeoutSeconds}s waiting for the checkout lock ${lock}`);
}

async function waitFor(previous: Promise<unknown>, deadline: number, timeoutSeconds: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timedOut(timeoutSeconds, "(held in this process)")), Math.max(0, deadline - Date.now()));
  });
  try {
    await Promise.race([previous, expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function withFileLock<T>(dir: string, work: () => Promise<T>, deadline: number, timeoutSeconds: number): Promise<T> {
  const lock = await checkoutLockPath(dir);
  const wait = String(Math.max(1, Math.ceil((deadline - Date.now()) / 1000)));
  return Open3.popen3(
    "flock", "-w", wait, "-E", String(FLOCK_TIMED_OUT), lock, "sh", "-c", "echo locked; exec cat >/dev/null",
    async (stdin, stdout, stderr, waitThr) => {
      const line = await stdout.getsAsync();
      if (line?.trim() !== "locked") {
        const status = await waitThr.value();
        if (status.exitstatus() === FLOCK_TIMED_OUT) throw timedOut(timeoutSeconds, lock);
        const message = String(await stderr.readAsync()).trim();
        throw new VerbExit(1, `could not take the checkout lock ${lock}: ${message || `flock exited ${status.exitstatus()}`}`);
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
