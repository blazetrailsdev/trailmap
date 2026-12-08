import { getFs } from "@blazetrails/ruby-compat";
import { pathToFileURL } from "url";
import { trailsCheckoutDir } from "../config/trails-checkout.ts";

/** One unit of a package's `parity.config.ts`. */
export interface ParityUnit {
  name: string;
  tsRoot: string;
  testRoot?: string;
  testGlobs?: string[];
  privates?: boolean;
  rubyRoot?: string;
}

/** A package's `parity.config.ts` default export. */
export interface ParityConfig {
  units: ParityUnit[];
  unportedFiles?: { pattern?: string | RegExp; testFile?: string; reason: string }[];
  exempt?: Record<string, string>;
  conventions?: Record<string, unknown[]>;
}

/**
 * `packages/<name>/parity.config.ts` from the local trails checkout, imported
 * as the module it is: every package config imports only types, so Node runs
 * it with its types stripped and nothing else from trails loads.
 *
 * The file's mtime is part of the import URL, so an updated checkout is read
 * again instead of served from the module cache. Null when there is no
 * checkout or the package has no config.
 */
export async function packageParityConfig(name: string): Promise<ParityConfig | null> {
  const dir = trailsCheckoutDir();
  if (dir === null || !/^[a-z0-9][a-z0-9-]*$/.test(name)) return null;
  const path = `${dir}/packages/${name}/parity.config.ts`;
  const fs = getFs();
  if (!fs.existsSync(path)) return null;
  const url = pathToFileURL(path);
  url.searchParams.set("mtime", String(fs.statSync(path).mtime.getTime()));
  const module = (await import(url.href)) as { default: ParityConfig };
  return module.default;
}
