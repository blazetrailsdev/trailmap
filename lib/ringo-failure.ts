/**
 * Why ringo could not be reached, worded from the errno so the Rails twin
 * (rails/lib/fleet/relay.rb) says the same: `fetch` throws `fetch failed`
 * with the errno on `cause`, and Net::HTTP its own message.
 */
const CAUSES: Record<string, string> = {
  ECONNREFUSED: "connection refused",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "host not found",
  ECONNRESET: "connection reset",
};

function unreachableReason(error: unknown): string {
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  const code = typeof cause?.code === "string" ? cause.code : null;
  if (code !== null) {
    if (CAUSES[code]) return CAUSES[code];
    if (code.startsWith("ERR_TLS") || code.startsWith("ERR_SSL") || code.includes("CERT")) return "TLS failed";
    return code;
  }
  return error instanceof Error ? error.message : String(error);
}

/** 504 for a ringo that did not answer in time, 502 for one that could not be reached. */
export function ringoFailure(error: unknown, timeoutMs: number): { plain: string; status: number } {
  if (error instanceof Error && error.name === "TimeoutError") {
    return { plain: `ringo did not answer in ${timeoutMs / 1000}s`, status: 504 };
  }
  return { plain: `ringo is unreachable: ${unreachableReason(error)}`, status: 502 };
}
