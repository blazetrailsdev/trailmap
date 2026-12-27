import { ApiCallArgsStat } from "../../app/models/stats-sync/api-call-args-stat.ts";
import { ApiCallsStat } from "../../app/models/stats-sync/api-calls-stat.ts";
import { ApiComparePrivatesStat } from "../../app/models/stats-sync/api-compare-privates-stat.ts";
import { ApiCompareStat } from "../../app/models/stats-sync/api-compare-stat.ts";
import { RunCoverage } from "../../app/models/stats-sync/run-coverage.ts";
import { TestCompareStat } from "../../app/models/stats-sync/test-compare-stat.ts";

/** Where a `parity-outputs-<sha>` artifact holds the file. */
export const PARITY_STATS_PATH = "packages/parity/lib/output/parity-stats.v1.json";

/**
 * When the push run of trails#11883, the first to upload the file, was created.
 * It is a time because PRs do not merge in number order.
 */
export const FIRST_PARITY_STATS_RUN_AT = "2026-12-26T13:39:36Z";

type Figures = Record<string, number>;

/** The shape of trails' `packages/parity/lib/parity-stats.v1.schema.json`. */
export interface ParityStats {
  version: 1;
  sha: string;
  coverage: {
    scope: "full" | "scoped" | "changed";
    packages: string[];
    excluded: { package: string; reason: string }[];
    gates: Record<string, { packages: string[]; enrollment: string; enrollmentHash: string }>;
  };
  gates: Record<string, { packages?: Record<string, Figures>; total?: Figures | null }>;
}

/** A file the sync cannot read as v1. It is reported by commit and never replaced by the log. */
export class ParityStatsShapeError extends Error {}

const API = ["matched", "total", "misplaced", "missing"];
const CALLS = ["matched", "total", "mismatched"];
/** Each gate's integer figures; every one also has a `percent`. */
const PACKAGE_GATES: Record<string, string[]> = {
  "parity:api": API,
  "parity:api:privates": API,
  "parity:test": [
    "matched", "total", "skipped", "filesMapped", "filesTotal", "misplaced", "assertionCountMismatch", "assertionKindMismatch",
  ],
};
const TOTAL_GATES = ["parity:api:calls", "parity:api:calls:args"];
const GATES = [...Object.keys(PACKAGE_GATES), ...TOTAL_GATES];
const LEDGER = "parity:api:pins:ledger";

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new ParityStatsShapeError(`parity-stats.v1.json: ${what}`);
}

function object(value: unknown, at: string): Record<string, unknown> {
  check(typeof value === "object" && value !== null && !Array.isArray(value), `${at} is not an object`);
  return value as Record<string, unknown>;
}

function names(value: unknown, at: string): void {
  check(
    Array.isArray(value) && value.every((v) => typeof v === "string") && new Set(value).size === value.length,
    `${at} is not a list of distinct names`,
  );
}

function figures(value: unknown, integers: string[], at: string): void {
  const row = object(value, at);
  for (const key of integers) check(Number.isInteger(row[key]), `${at}.${key} is not an integer`);
  check(typeof row.percent === "number", `${at}.percent is not a number`);
}

/** Every gate of the v1 list, and no other but the ledger, which a scoped run leaves out. */
function gatesIn(value: unknown, at: string): Record<string, unknown> {
  const gates = object(value, at);
  for (const gate of GATES) check(gate in gates, `${at} has no ${gate}`);
  for (const gate of Object.keys(gates)) check(GATES.includes(gate) || gate === LEDGER, `${at} has an unknown gate ${gate}`);
  return gates;
}

/** `text` as the file of commit `sha`, or a ParityStatsShapeError. */
export function parseParityStats(text: string, sha: string): ParityStats {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ParityStatsShapeError("parity-stats.v1.json: the file is not JSON");
  }
  const stats = object(json, "the file");
  check(stats.version === 1, `unknown version ${JSON.stringify(stats.version)}`);
  check(stats.sha === sha, `sha is ${JSON.stringify(stats.sha)}, not the commit's`);

  const coverage = object(stats.coverage, "coverage");
  check(["full", "scoped", "changed"].includes(coverage.scope as string), `unknown scope ${JSON.stringify(coverage.scope)}`);
  names(coverage.packages, "coverage.packages");
  check(Array.isArray(coverage.excluded), "coverage.excluded is not a list");
  for (const entry of coverage.excluded) {
    const { package: name, reason } = object(entry, "coverage.excluded[]");
    check(typeof name === "string", "coverage.excluded[].package is not a name");
    check(["not-enrolled", "out-of-scope", "ts-only", "exempt"].includes(reason as string), `${name} has an unknown reason`);
  }
  for (const [gate, value] of Object.entries(gatesIn(coverage.gates, "coverage.gates"))) {
    const at = `coverage.gates["${gate}"]`;
    const { packages, enrollment, enrollmentHash } = object(value, at);
    names(packages, `${at}.packages`);
    check(["compareApi", "compareTests", "sources"].includes(enrollment as string), `${at} has an unknown enrollment`);
    check(/^[0-9a-f]{64}$/.test(String(enrollmentHash)), `${at}.enrollmentHash is not a SHA-256`);
  }

  const gates = gatesIn(stats.gates, "gates");
  for (const [gate, integers] of Object.entries(PACKAGE_GATES)) {
    const packages = object(object(gates[gate], gate).packages, `${gate}.packages`);
    for (const [name, row] of Object.entries(packages)) figures(row, integers, `${gate} ${name}`);
  }
  for (const gate of TOTAL_GATES) {
    const { total } = object(gates[gate], gate);
    if (total !== null) figures(total, CALLS, `${gate}.total`);
  }
  if (LEDGER in gates) {
    const { rows } = object(gates[LEDGER], LEDGER);
    check(Array.isArray(rows), `${LEDGER}.rows is not a list`);
    for (const entry of rows) {
      const row = object(entry, `${LEDGER}.rows[]`);
      for (const key of ["source", "package", "kind"]) check(typeof row[key] === "string", `${LEDGER}.rows[].${key} is not a string`);
      check(Number.isInteger(row.rows), `${LEDGER}.rows[].rows is not an integer`);
    }
  }
  return json as ParityStats;
}

/**
 * Store one commit's file: its `run_coverage` row and its rows in the five
 * compare tables, all under the file's scope. A gate stores only packages its
 * coverage lists, and the two call totals (`package = 'all'`) are stored only
 * from a full run.
 */
export async function storeParityStats(stats: ParityStats, repository: string, prNumber: number): Promise<void> {
  const { scope, packages, excluded, gates } = stats.coverage;
  const key = { merge_commit_sha: stats.sha, pr_number: prNumber, repository, scope };
  const row = (gate: string, name: string, { matched, total, percent }: Figures, rest: Record<string, number>) => ({
    ...key, coverage_hash: gates[gate].enrollmentHash, package: name, matched, total, percent, ...rest,
  });
  const rowsOf = (gate: string, map: (f: Figures) => Record<string, number>) =>
    Object.entries(stats.gates[gate].packages!)
      .filter(([name]) => gates[gate].packages.includes(name))
      .map(([name, f]) => row(gate, name, f, map(f)));
  const totalOf = (gate: string) => {
    const total = stats.gates[gate].total;
    return scope === "full" && total ? [row(gate, "all", total, { mismatched: total.mismatched })] : [];
  };
  const tables = [
    [ApiCompareStat, rowsOf("parity:api", ({ misplaced, missing }) => ({ misplaced, missing }))],
    [ApiComparePrivatesStat, rowsOf("parity:api:privates", ({ missing }) => ({ missing }))],
    [TestCompareStat, rowsOf("parity:test", (f) => ({
      skipped: f.skipped, files_mapped: f.filesMapped, files_total: f.filesTotal, misplaced: f.misplaced,
      assertion_count_mismatch: f.assertionCountMismatch, assertion_kind_mismatch: f.assertionKindMismatch,
    }))],
    [ApiCallsStat, totalOf("parity:api:calls")],
    [ApiCallArgsStat, totalOf("parity:api:calls:args")],
  ] as const;

  // One transaction, so a failure leaves no `run_coverage` row marking the commit read.
  await RunCoverage.transaction(async () => {
    for (const [model, rows] of tables) {
      // The file replaces what the commit's log gave, a package it no longer has included.
      await model.where({ merge_commit_sha: stats.sha, scope }).deleteAll();
      if (rows.length > 0) await model.insertAll(rows);
    }
    await RunCoverage.where({ merge_commit_sha: stats.sha, scope: "unread" }).deleteAll();
    const coverage = { packages: JSON.stringify(packages), excluded: JSON.stringify(excluded), gates: JSON.stringify(gates) };
    await RunCoverage.insertAll([{ ...key, ...coverage, recorded_at: new Date().toISOString() }]);
  });
}
