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

  it("links each table row to the PR in its series' own repository", async () => {
    document.body.innerHTML = await cards();
    const point = { date: "2026-12-27", pr: 3, percent: 94.8, matched: 996, total: 1051 };
    const series = [["sidekiq", "blazetrailsdev/sidekiq"], ["arel", "blazetrailsdev/trails"]].map(([name, repository]) => ({ metric: "api", package: name, repository, points: [point] }));
    const answer = { metrics: [{ key: "api", label: "api:compare", gaps: null }], packages: ["arel", "sidekiq"], gaps_by_metric: { api: null }, max_packages: 8, series };
    vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify(answer)));
    const { pageLife } = await import("../../app/assets/javascripts/page-life.js");
    const { drawParity } = await import("../../vendor/ringo/parity-draw.js");
    const life = pageLife();
    drawParity(life);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The page opens with its default packages, of which this answer has `arel`.
    document.querySelector<HTMLElement>('[data-pkg="sidekiq"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    document.getElementById("tableToggle")!.click();
    expect([...document.querySelectorAll('a[href*="/pull/"]')].map((a) => a.getAttribute("href")).sort()).toEqual([
      "https://github.com/blazetrailsdev/sidekiq/pull/3",
      "https://github.com/blazetrailsdev/trails/pull/3",
    ]);
    life.end();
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
