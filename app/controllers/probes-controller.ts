import { env, getChildProcessAsync, getFs, getPath } from "@blazetrails/ruby-compat";
import { ApiController } from "./api-controller.ts";
import type { MigrationContext } from "@blazetrails/activerecord";
import { Story } from "../models/story.ts";
import { Hub } from "../models/hub.ts";
import {
  HUB_MIGRATIONS_PATH,
  hasHubDatabase,
  tasksDatabaseIdentity,
  tasksDatabasePath,
} from "../../config/database.ts";
import { tasksContentDir } from "../../config/tasks-content.ts";

/** One check's verdict. `error` is present exactly when `ok` is false. */
export interface Check {
  ok: boolean;
  error?: string;
  [detail: string]: unknown;
}

/** `deep` ran past its bound. The message is the 503's `error`. */
class DeepTimeout extends Error {
  constructor(bound: number) {
    super(`timeout: the ready queue took longer than ${bound}ms`);
  }
}

/**
 * `/up/ready` and `/up/deep` — the two probes beside `/up`.
 *
 * `/up` (the framework's `trails/health`) answers "did the process boot", touches no
 * dependency, and feeds the restart policy. It cannot see a process-up
 * failure: a database that will not open, an empty backlog after a failed
 * ingest, a tasks checkout the container cannot write. These probes can, and
 * they live in their own controller so that nothing here can ever make `/up`
 * go red.
 *
 * - `ready` answers "can this serve correct answers right now". Red means stop
 *   routing here, not restart. Every check runs on every request, so the body
 *   names every check whether or not an earlier one failed.
 * - `deep` computes a real ready queue. It is expensive on purpose and is
 *   called by the canary, never by a supervisor.
 *
 * Both are loopback-only, like the rest of the JSON API.
 */
export class ProbesController extends ApiController {
  /**
   * The keys are snake_case because they are wire names, like every other
   * JSON body this API answers (`bundle_total_loc`, `exit_code`): the readers
   * are `jq` and ringo's Go structs, not TypeScript.
   */
  async ready(): Promise<void> {
    const database = await this._check(() => this._checkDatabase());
    const checks: Record<string, Check> = {
      database,
      stories: this._checkStories(database),
      migrations: await this._check(() => this._checkMigrations()),
      hub_migrations: await this._check(() => this._checkHubMigrations()),
      checkout: await this._check(() => this._checkCheckout()),
      git_identity: await this._check(() => this._checkGitIdentity()),
    };
    const failing = Object.keys(checks).filter((name) => !checks[name]!.ok);
    await this.render({
      json: { status: failing.length === 0 ? "ok" : "unready", failing, checks },
      status: failing.length === 0 ? 200 : 503,
    });
  }

  /**
   * The queue is the unscoped one `GET /stories/ready` answers and the spawn
   * loop consumes, across every repository: the canary asks whether THAT queue
   * can be computed, not one repository's slice of it.
   *
   * It does not hold the pool's one connection across the ranking — each of
   * its six queries leases and returns it — so a `ready` arriving meanwhile is
   * not refused by the checkout timeout. It IS delayed: SQLite here is
   * synchronous and the ranking is CPU on the one thread, so everything else
   * the process serves waits roughly `latency_ms`.
   *
   * Two things keep that from compounding:
   *
   * - ONE RUN AT A TIME. A `deep` arriving while one is in flight awaits the
   *   same run and answers with its result (`_sharedQueue`), so overlapping
   *   canaries cost one ranking, not one each. Eight at once used to hold
   *   `ready` for 8.4s.
   * - A BOUND, `deepTimeoutMs`. Past it the answer is 503 naming the timeout.
   *   docs/deploy.md has the measurement it was chosen from, and what the
   *   bound can and cannot do: nothing in the process can interrupt a ranking
   *   that never yields, so a slow one is answered late, and red.
   */
  async deep(): Promise<void> {
    const started = performance.now();
    const bound = ProbesController.deepTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const rows = await Promise.race([
        this._sharedQueue(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new DeepTimeout(bound)), bound);
        }),
      ]);
      const latencyMs = Math.round(performance.now() - started);
      if (latencyMs > bound) throw new DeepTimeout(bound);
      await this.render({ json: { status: "ok", ready: { rows, latency_ms: latencyMs } } });
    } catch (e) {
      await this.render({ json: { status: "down", error: (e as Error).message }, status: 503 });
    } finally {
      clearTimeout(timer);
    }
  }

  /** The bound on one `deep`, in milliseconds. docs/deploy.md says why 5s. */
  static deepTimeoutMs = 5_000;

  private static inFlight: Promise<number> | null = null;

  /**
   * The ready queue's row count, from the run in flight if there is one. The
   * slot is cleared when the run settles, whichever way, and not when a caller
   * gives up on it: a run that outlived its bound is still running, and a
   * second one beside it is the stacking this exists to stop.
   */
  private _sharedQueue(): Promise<number> {
    const probes = ProbesController;
    if (probes.inFlight === null) {
      const run = (async () => {
        // What `GET /stories/ready` serves, but never from the kept rows: a
        // table that cannot be read must turn this red on the next call.
        return (await Story.readyQueue({ fresh: true })).stories.length;
      })();
      const clear = () => {
        if (probes.inFlight === run) probes.inFlight = null;
      };
      run.then(clear, clear);
      probes.inFlight = run;
    }
    return probes.inFlight;
  }

  /**
   * A check that RAISES is a red check, with its name in the body like any
   * other. Without this a throw anywhere in one is a bare 500 naming nothing.
   */
  private async _check(run: () => Promise<Check>): Promise<Check> {
    try {
      return await run();
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /**
   * Three questions, because the count alone cannot answer the first two: the
   * pool holds the file open, so a `tasks.db` moved aside or deleted after
   * boot keeps answering queries from the unlinked inode — green, and reading
   * a database the CLI and ringo no longer write.
   *
   * - The path `TASKS_DATABASE` names has to still be there.
   * - It has to be the SAME file the connection opened. A restore, a
   *   re-import or `cutover-import.sh` puts a different file at the path, so
   *   existence alone stays green while the connection reads the old inode.
   *   config/environment.ts records the path's `dev`/`ino` once the
   *   connection has opened it (`tasksDatabaseIdentity`), and this compares
   *   the path's identity now against that record.
   * - A count, the cheapest query that reads a real table, has to succeed.
   *
   * Where no identity was recorded — the filesystem adapter reports no `ino`,
   * or the process was not booted through config/environment.ts — the second
   * question degrades to the first, and the body says so in `identity`.
   */
  private async _checkDatabase(): Promise<Check> {
    let identity: string | undefined;
    const file = tasksDatabasePath();
    if (file) {
      const fs = getFs();
      if (!(await fs.exists(file))) {
        return { ok: false, error: `${file} is gone: the open connection is reading a file nothing else can see` };
      }
      const opened = tasksDatabaseIdentity();
      const now = opened !== null && opened.path === file && fs.stat ? await fs.stat(file) : null;
      if (opened === null || now === null || now.ino === undefined) {
        identity = "unchecked: no dev/ino was recorded for this file, so only its existence was";
      } else if (now.dev !== opened.dev || now.ino !== opened.ino) {
        return {
          ok: false,
          error:
            `${file} was replaced: the connection opened dev ${opened.dev} ino ${opened.ino}, ` +
            `and the path is now dev ${now.dev} ino ${now.ino}`,
        };
      }
    }
    return { ok: true, ...(identity ? { identity } : {}), stories: await Story.count() };
  }

  /**
   * A database that opens and holds no stories is a failed ingest, and the
   * spawn loop would tick on an empty queue. It reads the database check's
   * count rather than asking twice, so with the database red it reports that
   * it could not look — a different failure from "looked and found none".
   */
  private _checkStories(database: Check): Check {
    if (!database.ok) return { ok: false, error: "not counted: the database check failed" };
    const count = Number(database.stories);
    return count > 0 ? { ok: true, count } : { ok: false, count, error: "the stories table is empty" };
  }

  /**
   * A deploy replaces the container. If a migration did not run, every page
   * still renders and every other check here stays green, while the ready
   * queue ranks over columns that are not what the code expects.
   *
   * The head the code expects is READ FROM `db/migrate`, on every request, by
   * the pool's own `MigrationContext` — the object `trails db:migrate` asks
   * for the same list. It is not baked in at build time, for three reasons:
   *
   * - it cannot drift. A generated constant is a second copy of the directory
   *   and something has to regenerate it; this is the directory.
   * - it is where Rails reads it. `MigrationContext#migrations` lists the
   *   files (activerecord/lib/active_record/migration.rb:1303-1317), and
   *   `CheckPending` (:648) reaches it per request through
   *   `pool.migration_context.open.pending_migrations` (:758-770).
   * - the image ships `db/migrate` already, because the release task runs it.
   *
   * The cost is one directory listing per probe, of a directory with a handful
   * of entries.
   *
   * The two heads are compared for EQUALITY, which is deliberately MORE than
   * Rails asks of the same list. `needs_migration?` is `pending_migration_versions.size > 0`,
   * and that is `migrations.collect(&:version) - get_all_versions`
   * (migration.rb:1295-1301): files with no row, so a database that is ahead
   * passes it. This database is also migrated by the tasks CLI
   * (config/database.ts), and it is migrated FIRST (docs/deploy.md's merge
   * order), so a database AHEAD of the release is the safe half of a rollout:
   * ready, with a `warning`. Behind, or no version, is red.
   *
   * It asks `Story`'s pool, so it is the database the queue is read from. The
   * hub has its own history (`db/hub-migrate`), and `hub_migrations` below.
   */
  private async _checkMigrations(): Promise<Check> {
    return headCheck(Story.connectionPool().migrationContext, "db/migrate", true);
  }

  /**
   * The same comparison for the hub: Postgres's `schema_migrations` against
   * the last file under `db/hub-migrate`. `Hub`'s pool carries that path
   * (`hubEntry()`, config/database.ts), so its `MigrationContext` lists the hub's
   * history and not the task domain's. The boot guard
   * (config/initializers/hub-database.ts) only sees a hub with NO schema;
   * this sees one a migration behind, or ahead.
   *
   * With `HUB_DATABASE_URL` unset it is SKIPPED, green with a `skipped`
   * reason, not red: outside `test` that process never booted (the hub
   * initializer refuses it), so the only process that can answer this way is
   * one that legitimately has no hub. Production cannot reach the green
   * branch, and `scripts/smoke-prod.sh` fails a `skipped` answer anyway.
   */
  private async _checkHubMigrations(): Promise<Check> {
    if (!hasHubDatabase()) return { ok: true, skipped: "HUB_DATABASE_URL is not set" };
    return headCheck(Hub.connectionPool().migrationContext, HUB_MIGRATIONS_PATH);
  }

  /**
   * Writable is proven by writing. The probe is an empty directory, made and
   * removed: git does not track one, so an authoring commit racing this
   * request (`git add -A`) cannot pick it up, which a probe FILE could.
   *
   * A directory that was made and could not be removed is a red check naming
   * the leftover, so it is cleaned up by a person rather than accumulating
   * unseen — `git status` does not show an empty directory.
   *
   * A kill between the two calls leaves one too, with nobody to see the
   * check go red. Those are swept first, but only once they are older than
   * `probeSweepAgeMs`: a younger one may be a concurrent probe's, and
   * removing it would turn that probe red.
   */
  private async _checkCheckout(): Promise<Check> {
    const dir = tasksContentDir();
    if (dir === null) return { ok: false, error: "TASKS_DIR names no tasks checkout" };
    const fs = getFs();
    if (!fs.mkdtemp || !fs.rmdir) {
      return { ok: false, dir, error: "the filesystem adapter cannot make a directory asynchronously" };
    }
    await ProbesController.sweepProbes(dir);
    let probe: string;
    try {
      probe = await fs.mkdtemp(getPath().join(dir, ".up-ready-"));
    } catch (e) {
      return { ok: false, dir, error: (e as Error).message };
    }
    try {
      await fs.rmdir(probe);
    } catch (e) {
      return { ok: false, dir, error: `left ${probe} behind: ${(e as Error).message}` };
    }
    return { ok: true, dir };
  }

  /** How old an orphaned `.up-ready-*` directory must be before it is swept. */
  static probeSweepAgeMs = 5 * 60_000;

  /**
   * Best effort: a sweep that fails leaves the leftovers where they were,
   * which is no worse than before it ran, so it never decides the check.
   */
  private static async sweepProbes(dir: string): Promise<void> {
    const fs = getFs();
    if (!fs.readdir || !fs.stat || !fs.rmdir) return;
    const cutoff = Date.now() - ProbesController.probeSweepAgeMs;
    try {
      for (const name of await fs.readdir(dir)) {
        if (!name.startsWith(".up-ready-")) continue;
        const path = getPath().join(dir, name);
        try {
          if ((await fs.stat(path)).mtime.getTime() < cutoff) await fs.rmdir(path);
        } catch {
          // Gone already, or not ours to remove: the next probe tries again.
        }
      }
    } catch {
      // An unreadable checkout is the mkdtemp below's to report.
    }
  }

  /**
   * Authoring and ingest commit into the checkout, and git refuses with
   * "Author identity unknown" when it cannot name one (see the Dockerfile).
   * `git var` resolves each identity exactly as a commit there would — config,
   * then `GIT_AUTHOR_*` / `GIT_COMMITTER_*` / `EMAIL` — and fails as the
   * commit would. Reading `user.name` out of the config instead would go red
   * on a host that sets its identity through the environment.
   *
   * The directory reaches the shell as a variable, never spliced into the
   * command line, so there is no quoting to get wrong.
   */
  private async _checkGitIdentity(): Promise<Check> {
    const dir = tasksContentDir();
    if (dir === null) return { ok: false, error: "TASKS_DIR names no tasks checkout" };
    const child = await getChildProcessAsync();
    if (!child.capture2e) return { ok: false, error: "the child-process adapter cannot capture output" };
    for (const ident of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
      const [output, status] = await child.capture2e(`git -C "$UP_READY_DIR" var ${ident}`, {
        ...env,
        UP_READY_DIR: dir,
      });
      if (status.error) return { ok: false, error: status.error.message };
      if (status.status !== 0) return { ok: false, error: `${ident}: ${output.trim()}` };
    }
    return { ok: true };
  }
}

/**
 * One database's migration head against the last file its history holds,
 * compared for EQUALITY (see `_checkMigrations`). `dir` names the directory in
 * the error, so a red check says which of the two histories is out of step.
 */
async function headCheck(context: MigrationContext, dir: string, aheadIsReady = false): Promise<Check> {
  const expected = context.migrations.at(-1)?.version ?? null;
  const actual = (await context.currentVersion()) || null;
  const versions = { expected, actual };
  if (expected === null) {
    return { ok: false, ...versions, error: `no migrations found under ${context.migrationsPaths}` };
  }
  if (actual === expected) return { ok: true, ...versions };
  if (aheadIsReady && actual !== null && actual > expected) {
    return { ok: true, ...versions, warning: `schema_migrations is at ${actual}, and ${dir} expects ${expected}: the database is ahead of this release` };
  }
  return {
    ok: false,
    ...versions,
    error:
      `schema_migrations is at ${actual ?? "no version"}, and ${dir} expects ${expected}: ` +
      (actual !== null && actual > expected
        ? "the database is ahead of this release"
        : "a migration did not run"),
  };
}
