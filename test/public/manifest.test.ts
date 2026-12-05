import { describe, expect, it } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";

describe("the web app manifest", () => {
  it("is installable as a standalone app", async () => {
    const manifest = JSON.parse(await getFs().readFile("public/manifest.webmanifest", "utf8"));
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    expect(manifest.name).toBe("trailmap");
    expect(manifest.icons.some((icon: { sizes: string }) => icon.sizes === "512x512")).toBe(true);
  });

  it("is the same bytes in the Rails twin", async () => {
    const fs = getFs();
    expect(await fs.readFile("rails/public/manifest.webmanifest", "utf8")).toBe(
      await fs.readFile("public/manifest.webmanifest", "utf8"),
    );
  });
});
