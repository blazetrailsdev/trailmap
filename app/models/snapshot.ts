import type { Base } from "@blazetrails/activerecord";

/** What was built, and the connection and version it was built from. */
interface Slot {
  connection: object;
  version: string;
  value: Promise<unknown>;
}

const slots = new Map<string, Slot>();

/**
 * The version of the SQLite file behind `log`'s connection, and whether a
 * transaction is open on it: a rollback takes its rows back and leaves
 * `total_changes()` where it was, so what a transaction reads is never kept.
 *
 * `data_version` moves when ANOTHER connection commits (the CLI, the ingest,
 * the stats sync), `total_changes()` when this one writes. Both start again on
 * a new connection and could repeat an old pair, so the version also has the
 * newest id of `log`, a table that only grows, and a slot its connection.
 *
 * `withConnection`, never `leaseConnection`: a lease lasts the whole request,
 * and `tasks.db` has a pool of one, so a request awaiting another's build would
 * hold the connection that build needs.
 */
async function versionOf(log: typeof Base): Promise<{ connection: object; version: string; inTransaction: boolean }> {
  return log.withConnection(async (connection) => {
    const [row] = await connection.selectRows(
      `SELECT total_changes(), (SELECT data_version FROM pragma_data_version), (SELECT MAX(id) FROM ${log.quotedTableName()})`,
      "Snapshot Version",
    );
    return { connection, version: JSON.stringify(row), inTransaction: connection.isTransactionOpen() };
  });
}

/**
 * `build()`'s answer, kept under `name` until the database of `log` changes.
 *
 * For a whole-table read whose tables are all in that ONE database and which
 * depends on nothing else: not the time, not the request, not the hub. The
 * version is read BEFORE the build, so a write that lands during it leaves the
 * value under a version that is already past. One value is kept per name, and
 * every request shares it: a caller must not change it, and it must hold no
 * records.
 */
export async function snapshot<T>(log: typeof Base, name: string, build: () => Promise<T>): Promise<T> {
  const { connection, version, inTransaction } = await versionOf(log);
  if (inTransaction) return build();
  const held = slots.get(name);
  if (held !== undefined && held.connection === connection && held.version === version) {
    return held.value as Promise<T>;
  }
  const slot: Slot = { connection, version, value: build() };
  slots.set(name, slot);
  slot.value.catch(() => {
    if (slots.get(name) === slot) slots.delete(name);
  });
  return slot.value as Promise<T>;
}

/** The constant Zeitwerk requires this file to define (RFC 0213). */
export const Snapshot = { snapshot };
