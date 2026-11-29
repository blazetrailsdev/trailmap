// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getFs } from "@blazetrails/ruby-compat";

/**
 * `drawParity(life)`: ringo's vendored chart, as scripts/vendor-ringo.sh emits
 * it. What would outlive the page under Turbo Drive goes through the life.
 */
describe("drawParity", () => {
  afterEach(() => vi.restoreAllMocks());

  it("owns its resize listener and its data fetch through the page life", async () => {
    document.body.innerHTML = await cards();
    const life = {
      listen: vi.fn(),
      later: vi.fn(),
      fetch: vi.fn(() => new Promise<Response>(() => {})),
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

  it("paints nothing when the page is left while its data is in flight", async () => {
    document.body.innerHTML = await cards();
    let answer: (response: Response) => void = () => {};
    vi.spyOn(window, "fetch").mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { pageLife } = await import("../../app/assets/javascripts/page-life.js");
    const { drawParity } = await import("../../vendor/ringo/parity-draw.js");
    const life = pageLife();
    drawParity(life);
    life.end();
    answer(new Response(JSON.stringify({ error: "late" })));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.getElementById("err")?.textContent).toBe("");
  });

  it("paints nothing when the page is left while the response body is read", async () => {
    document.body.innerHTML = await cards();
    let finish: (value: unknown) => void = () => {};
    const response = new Response("{}");
    vi.spyOn(response, "json").mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    vi.spyOn(window, "fetch").mockResolvedValue(response);
    const { pageLife } = await import("../../app/assets/javascripts/page-life.js");
    const { drawParity } = await import("../../vendor/ringo/parity-draw.js");
    const life = pageLife();
    drawParity(life);
    await new Promise((resolve) => setTimeout(resolve, 10));
    life.end();
    finish({ error: "late" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.getElementById("err")?.textContent).toBe("");
  });
});

async function cards(): Promise<string> {
  return String(await (await getFs()).readFile!("app/views/parity-graphs/_cards.html.tse", "utf8"));
}
