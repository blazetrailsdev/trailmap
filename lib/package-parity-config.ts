import { getFs } from "@blazetrails/ruby-compat";
import { pathToFileURL } from "url";
import { trailsCheckoutDir } from "../config/trails-checkout.ts";

/** One unit of a package's `parity.config.ts` (trails `ParityPackage`). */
export interface ParityUnit {
  name: string;
  tsRoot: string;
  testRoot?: string;
  testGlobs?: string[];
  privates?: boolean;
  rubyRoot?: string;
}

/**
 * One `unportedFiles` entry (trails `UnportedFile`): a source `pattern`, a
 * whole Rails `testFile`, or, with `tests`, only those tests of `testFile`
 * (narrowed to one Ruby class by `className`).
 */
export interface UnportedEntry {
  reason: string;
  pattern?: string;
  testFile?: string;
  tests?: string[];
  className?: string;
  package?: string;
}

/** A package's `parity.config.ts` default export (trails `PackageParityConfig`). */
export interface ParityConfig {
  units: ParityUnit[];
  unportedFiles?: UnportedEntry[];
  conventions?: Record<string, unknown[]>;
}

/** The config, or why the file that exists could not be read. */
export type ParityConfigRead = { config: ParityConfig; path: string } | { error: string; path: string };

/**
 * `packages/<name>/parity.config.ts` from the local trails checkout, imported
 * as the module it is: every package config imports only types, so Node runs
 * it with its types stripped and nothing else from trails loads.
 *
 * The file's mtime is part of the import URL, so an updated checkout is read
 * again instead of served from the module cache. Null when there is no
 * checkout or the package has no config. A file that does not import (a
 * checkout mid-merge) or whose export has no `units` array is an `error`, so
 * the page says so instead of failing. A non-array `unportedFiles` or
 * convention table is dropped, so the view only ever iterates arrays.
 */
export async function packageParityConfig(name: string): Promise<ParityConfigRead | null> {
  const dir = trailsCheckoutDir();
  if (dir === null || !/^[a-z0-9][a-z0-9-]*$/.test(name)) return null;
  const path = `${dir}/packages/${name}/parity.config.ts`;
  const fs = getFs();
  if (!fs.existsSync(path)) return null;
  const url = pathToFileURL(path);
  url.searchParams.set("mtime", String(fs.statSync(path).mtime.getTime()));
  let config: unknown;
  try {
    config = ((await import(url.href)) as { default?: unknown }).default;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), path };
  }
  if (typeof config !== "object" || config === null || !Array.isArray((config as ParityConfig).units)) {
    return { error: "its default export has no units array", path };
  }
  const { units, unportedFiles, conventions } = config as Record<string, unknown>;
  return {
    config: {
      units: units as ParityUnit[],
      unportedFiles: Array.isArray(unportedFiles) ? (unportedFiles as UnportedEntry[]) : [],
      conventions: Object.fromEntries(
        Object.entries(typeof conventions === "object" && conventions !== null ? conventions : {}).filter(([, rows]) => Array.isArray(rows)),
      ) as Record<string, unknown[]>,
    },
    path,
  };
}
