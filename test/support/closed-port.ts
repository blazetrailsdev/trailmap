import { getHttpAsync } from "@blazetrails/ruby-compat";

/**
 * A port that was listening a moment ago and is now closed, so a fetch to it
 * is a real refused connection. Port 1 is not: fetch refuses it as a "bad
 * port" before connecting, with no `code`.
 */
export async function closedPort(): Promise<number> {
  const server = (await getHttpAsync()).createServer((_req, res) => res.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address && typeof address === "object" ? address.port : 0;
}

/** A ringo origin nothing listens on. */
export async function closedRingoBase(): Promise<string> {
  return `http://127.0.0.1:${await closedPort()}`;
}
