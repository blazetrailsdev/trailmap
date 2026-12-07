import { env, getFs, getHttpAsync } from "@blazetrails/ruby-compat";
import { rfcSessionStub } from "./lib/rfc-session-stub.ts";

/**
 * A stand-in ringo origin for screenshots: it answers the session archive's
 * endpoints from test/fixtures/ringo-archive, so `/sessions`, a PR's timeline
 * and a transcript render on a box with no ringo, and the fleet stream and
 * reads from its dashboard.json, so `/dashboard` draws a row in each of
 * Getting CI green, Reviewer convergence and Ready to merge, and an RFC
 * discussion session with one refine running, so `/rfc/<id>/session` draws
 * (scripts/lib/rfc-session-stub.ts), and a repo's pulls tab draws its External
 * inbox: a Trusted row, an untrusted one, and a held group under its PR, and
 * `/releases/<version>` a release run waiting on an npm passkey
 * (releases.json, files/release-*.log).
 * Both apps read it:
 *
 *   pnpm ringo:stub                       # listens on 127.0.0.1:8399
 *   RINGO_BASE=http://127.0.0.1:8399 bin/trails server
 *   RINGO_BASE=http://127.0.0.1:8399 rails/bin/rails server
 *
 * `/sessions/file?p=<path>` serves `files/<path>`, slashes in a pane log's
 * path spelled `__` (`panes/42.log` is `files/panes__42.log`).
 */
const ROOT = "test/fixtures/ringo-archive";
const PORT = Number(env.RINGO_STUB_PORT ?? 8399);

const DASHBOARD = JSON.parse(await getFs().readFile(`${ROOT}/dashboard.json`, "utf-8")) as Record<string, unknown>;

async function answer(url: URL): Promise<{ status: number; type: string; body: string }> {
  if (url.pathname !== "/events" && url.pathname in DASHBOARD) {
    return { status: 200, type: "application/json", body: JSON.stringify(DASHBOARD[url.pathname]) };
  }
  const json = (name: string) => getFs().readFile(`${ROOT}/${name}`, "utf-8").then((body) => ({ status: 200, type: "application/json", body }));
  if (url.pathname === "/api/sessions") return json("sessions.json");
  if (url.pathname === "/api/sessions/status") return json("status.json");
  if (url.pathname === "/api/sessions/timeline") return json("timeline.json");
  if (url.pathname === "/api/releases") return json("releases.json");
  if (url.pathname === "/releases/output") {
    const id = url.searchParams.get("id") ?? "";
    if (!/^[A-Za-z0-9.-]+$/.test(id)) return { status: 404, type: "text/plain", body: "unknown release run" };
    try {
      return { status: 200, type: "text/plain", body: await getFs().readFile(`${ROOT}/files/${id}.log`, "utf-8") };
    } catch {
      return { status: 404, type: "text/plain", body: "unknown release run" };
    }
  }
  if (url.pathname === "/sessions/file") {
    const p = url.searchParams.get("p") ?? "";
    const name = p.startsWith("panes/") ? p.replace("/", "__") : p;
    try {
      return { status: 200, type: "text/plain", body: await getFs().readFile(`${ROOT}/files/${name}`, "utf-8") };
    } catch {
      return { status: 404, type: "text/plain", body: `no fixture for ${p}` };
    }
  }
  return { status: 404, type: "text/plain", body: "not a stubbed ringo endpoint" };
}

const rfcSessions = rfcSessionStub();
rfcSessions.spawns.push(
  { mode: "refine", pane: "%11", startedAt: "2026-12-01T10:00:00Z", state: "running" },
  { mode: "sunset", pane: "%9", startedAt: "2026-12-01T09:00:00Z", state: "done" },
);

const http = await getHttpAsync();
http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://stub");
    if (url.pathname === "/events") {
      // One frame, then held open as ringo holds it.
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify(DASHBOARD.events)}\n\n`);
      return;
    }
    const posted = await new Promise<string>((resolve) => {
      let text = "";
      req.on("data", (chunk) => (text += new TextDecoder().decode(chunk)));
      req.on("end", () => resolve(text));
    });
    const session = rfcSessions.answer(req.method ?? "GET", url, posted);
    // The stub's session panes all show the fixture's one screen.
    if (/^\/pane\/\d+\/screen$/.test(url.pathname)) url.pathname = "/pane/11/screen";
    const { status, type, body } = session ? { ...session, type: "application/json" } : await answer(url);
    res.writeHead(status, { "content-type": type });
    res.end(body);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`ringo stub on http://127.0.0.1:${PORT}`));
