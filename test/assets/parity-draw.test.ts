// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";

/**
 * `drawParity(life)`: ringo's vendored chart, as scripts/vendor-ringo.sh emits
 * it. What would outlive the page under Turbo Drive goes through the life.
 */
describe("drawParity", () => {
  it("owns its resize listener and its data fetch through the page life", async () => {
    document.body.innerHTML = String(await (await getFs()).readFile!("app/views/parity-graphs/_cards.html.tse", "utf8"));
    const life = {
      listen: vi.fn(),
      later: vi.fn(),
      fetch: vi.fn(() => new Promise(() => {})),
    };
    const addEventListener = vi.spyOn(window, "addEventListener");
    const { drawParity } = await import("../../vendor/ringo/parity-draw.js");
    drawParity(life);
    expect(life.listen).toHaveBeenCalledWith(window, "resize", expect.any(Function));
    expect(addEventListener).not.toHaveBeenCalledWith("resize", expect.anything());
    expect(life.fetch).toHaveBeenCalledWith(expect.stringMatching(/^\/graphs\/parity\/data\?metrics=/));
    life.listen.mock.calls[0][2]();
    expect(life.later).toHaveBeenCalledWith(expect.any(Function), 150);
  });
});
