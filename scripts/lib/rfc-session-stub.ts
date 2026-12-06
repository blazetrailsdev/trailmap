/**
 * ringo's RFC discussion sessions and `/api/rfc-spawns`, in memory and without
 * tmux, for `pnpm ringo:stub` and the tests. `park()` is ringo's five idle minutes.
 */
export interface StubAnswer {
  status: number;
  /** Bytes for an answer that is not well-formed UTF-8 text. */
  body: string | Uint8Array;
}

export function rfcSessionStub() {
  const sessions = new Map<string, { sessionId: string; pane: string | null; turns: unknown[]; lastScreen?: string }>();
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
      // ringo captures the pane before it parks: the stub's screen is the last thing said.
      for (const session of sessions.values()) {
        if (session.pane !== null) session.lastScreen = `❯ ${JSON.stringify(session.turns.at(-1))}`.slice(0, 200);
        session.pane = null;
      }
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
        return json({ state: session.pane ? "live" : "parked", pane: session.pane ?? "", sessionId: session.sessionId, lastDialogAt: "2026-12-01T10:00:00Z", ...(session.pane ? {} : { lastScreen: session.lastScreen }) });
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
        // ringo hands back the live pane of a session it is already running.
        const running = sessions.get(request.slug);
        if (running?.sessionId === request.sessionId && running.pane !== null) return json({ pane: running.pane });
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
