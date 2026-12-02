/**
 * ringo's RFC discussion sessions and `/api/rfc-spawns`, in memory: what
 * `webhook/rfcsession.go` and `webhook/rfcspawns.go` answer, without tmux.
 * `pnpm ringo:stub` serves it for the Session tab's screenshots, and the
 * model and controller tests drive it. `park()` is ringo's five idle minutes.
 */
export interface StubAnswer {
  status: number;
  body: string;
}

export function rfcSessionStub() {
  const sessions = new Map<string, { sessionId: string; pane: string | null; turns: unknown[] }>();
  const asked: string[] = [];
  let panes = 60;
  const json = (value: unknown): StubAnswer => ({ status: 200, body: JSON.stringify(value) });
  const user = (text: string) => ({ type: "user", message: { role: "user", content: text } });
  const assistant = (text: string) => ({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }, { type: "tool_use", name: "Read" }] },
  });

  return {
    asked,
    spawns: [] as Record<string, unknown>[],
    /** ringo closing every pane after five idle minutes. */
    park() {
      for (const session of sessions.values()) session.pane = null;
    },
    /** ringo's answer, or null for a path that is not one of these. */
    answer(method: string, url: URL, body: string): StubAnswer | null {
      const slug = url.searchParams.get("slug") ?? "";
      if (url.pathname === "/api/rfc-spawns") return json(this.spawns);
      if (!url.pathname.startsWith("/rfc-session/")) return null;
      asked.push(`${method} ${url.pathname}`);
      if (url.pathname === "/rfc-session/status") {
        const session = sessions.get(slug);
        if (!session) return json({ state: "none", pane: "", sessionId: "", lastDialogAt: null });
        return json({ state: session.pane ? "live" : "parked", pane: session.pane ?? "", sessionId: session.sessionId, lastDialogAt: "2026-12-01T10:00:00Z" });
      }
      if (url.pathname === "/rfc-session/transcript") {
        const session = sessions.get(slug);
        if (!session || session.sessionId !== url.searchParams.get("sessionId") || session.turns.length === 0) {
          return { status: 404, body: "no transcript for that session\n" };
        }
        return json(session.turns);
      }
      const request = JSON.parse(body) as { slug: string; sessionId: string; text?: string };
      if (!/^[0-9a-fA-F-]{36}$/.test(request.sessionId)) return { status: 400, body: "sessionId must be a UUID\n" };
      if (url.pathname === "/rfc-session/start") {
        const session = { sessionId: request.sessionId, pane: `%${++panes}`, turns: [] as unknown[] };
        sessions.set(request.slug, session);
        // Claude reads the RFC, then says it is ready: the transcript exists.
        session.turns.push({ type: "user", isMeta: true, message: { content: "discussion prompt" } }, assistant(`Read ${request.slug}. Ask away.`));
        return json({ pane: session.pane });
      }
      if (url.pathname === "/rfc-session/send") {
        const session = sessions.get(request.slug) ?? { sessionId: request.sessionId, pane: null, turns: [] };
        sessions.set(request.slug, session);
        const resumed = session.pane === null;
        if (resumed) session.pane = `%${++panes}`;
        session.turns.push(user(request.text ?? ""), assistant(`You said: ${request.text}`));
        return json({ pane: session.pane, resumed });
      }
      return null;
    },
  };
}
