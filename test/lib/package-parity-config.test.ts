import { afterEach, describe, expect, it } from "vitest";
import { getFs, getOs, getPath } from "@blazetrails/ruby-compat";
import { Trails } from "@blazetrails/trailties";
import { packageParityConfig } from "../../lib/package-parity-config.ts";
import { trailsCheckoutDir } from "../../config/trails-checkout.ts";

const x = () => Trails.application!.config.x;

afterEach(() => {
  x().trails.dir = undefined;
  x().tasks.dir = undefined;
});

function checkout(units: string): string {
  const dir = getFs().mkdtempSync!(getPath().join(getOs().tmpdir!(), "trails-checkout-"));
  getFs().mkdirSync(`${dir}/packages/arel`, { recursive: true });
  getFs().writeFileSync(`${dir}/packages/arel/parity.config.ts`, `export default { units: ${units} };\n`);
  x().trails.dir = dir;
  return dir;
}

describe("trailsCheckoutDir", () => {
  it("is TRAILS_DIR when set, else trails/ beside the tasks checkout", () => {
    x().tasks.dir = "/srv/github/tasks";
    expect(trailsCheckoutDir()).toBe("/srv/github/trails");
    x().trails.dir = "/elsewhere/trails/";
    expect(trailsCheckoutDir()).toBe("/elsewhere/trails");
  });
});

describe("packageParityConfig", () => {
  it("imports the package's config and reads it again once the file changes", async () => {
    const dir = checkout(`[{ name: "arel", tsRoot: "a" }]`);
    expect(await packageParityConfig("arel")).toEqual({ config: { units: [{ name: "arel", tsRoot: "a" }], unportedFiles: [], conventions: {} }, path: `${dir}/packages/arel/parity.config.ts` });
    getFs().writeFileSync(`${dir}/packages/arel/parity.config.ts`, `export default { units: [{ name: "arel", tsRoot: "b" }] };\n`);
    getFs().utimesSync!(`${dir}/packages/arel/parity.config.ts`, new Date(), new Date(Date.now() + 5000));
    expect(await packageParityConfig("arel")).toMatchObject({ config: { units: [{ tsRoot: "b" }] } });
  });

  it("has none for a package without a config or a name that is not a package directory", async () => {
    checkout("[]");
    expect(await packageParityConfig("nope")).toBeNull();
    expect(await packageParityConfig("../arel")).toBeNull();
  });

  it("reports a config that does not import, or has no units array, instead of throwing", async () => {
    const dir = checkout("[]");
    const file = `${dir}/packages/arel/parity.config.ts`;
    getFs().writeFileSync(file, "export default { units: 'none' };\n");
    getFs().utimesSync!(file, new Date(), new Date(Date.now() + 5000));
    expect(await packageParityConfig("arel")).toEqual({ error: "its default export has no units array", path: file });
    getFs().writeFileSync(file, "export default {;\n");
    getFs().utimesSync!(file, new Date(), new Date(Date.now() + 10000));
    expect(await packageParityConfig("arel")).toMatchObject({ path: file, error: expect.any(String) });
  });

  it("drops a non-array unportedFiles or convention table", async () => {
    const dir = checkout("[]");
    const file = `${dir}/packages/arel/parity.config.ts`;
    getFs().writeFileSync(file, "export default { units: [], unportedFiles: 'x', conventions: { a: null, b: [1] } };\n");
    getFs().utimesSync!(file, new Date(), new Date(Date.now() + 5000));
    expect(await packageParityConfig("arel")).toEqual({ config: { units: [], unportedFiles: [], conventions: { b: [1] } }, path: file });
  });
});
