/**
 * One wording per cause for an unreachable ringo, the same as the Rails twin's
 * `Fleet::Relay.unreachable_reason` (rails/test/lib/fleet_test.rb).
 */
import { describe, expect, it } from "vitest";
import { closedPort } from "../support/closed-port.ts";
import { ringoFailure, unreachableReason } from "../../lib/ringo-failure.ts";

/** undici's shape: `fetch failed`, the code on `cause`. */
function fetchFailed(code: string): TypeError {
  return new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
}

describe("ringoFailure", () => {
  it("words a refused connection from a real closed port", async () => {
    const port = await closedPort();
    const error = await fetch(`http://127.0.0.1:${port}/x`).catch((e: unknown) => e);

    expect(ringoFailure(error, 5000)).toEqual({ plain: "ringo is unreachable: connection refused", status: 502 });
  });

  it("words a refused connection to localhost, where happy eyeballs tries every address", async () => {
    const port = await closedPort();
    const error = await fetch(`http://localhost:${port}/x`).catch((e: unknown) => e);

    expect(unreachableReason(error)).toBe("connection refused");
  });

  it("words each cause the same as the Rails twin", () => {
    const cases: [string, string][] = [
      ["ECONNREFUSED", "connection refused"],
      ["ENOTFOUND", "host not found"],
      ["EAI_AGAIN", "host not found"],
      ["EAI_NONAME", "host not found"],
      ["EAI_FAIL", "host not found"],
      ["ECONNRESET", "connection reset"],
      ["EPIPE", "connection reset"],
      ["UND_ERR_SOCKET", "connection reset"],
      ["UND_ERR_CLOSED", "connection reset"],
      ["EPROTO", "TLS failed"],
      ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "TLS failed"],
      ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "TLS failed"],
      ["DEPTH_ZERO_SELF_SIGNED_CERT", "TLS failed"],
      ["SELF_SIGNED_CERT_IN_CHAIN", "TLS failed"],
      ["CERT_HAS_EXPIRED", "TLS failed"],
      ["CERT_NOT_YET_VALID", "TLS failed"],
      ["HOSTNAME_MISMATCH", "TLS failed"],
      ["ERR_SSL_WRONG_VERSION_NUMBER", "TLS failed"],
      ["ERR_TLS_CERT_ALTNAME_INVALID", "TLS failed"],
      ["EHOSTUNREACH", "EHOSTUNREACH"],
    ];
    for (const [code, reason] of cases) expect(unreachableReason(fetchFailed(code)), code).toBe(reason);
  });

  it("says a timeout in seconds, as a 504", () => {
    const timeout = Object.assign(new Error("aborted"), { name: "TimeoutError" });
    expect(ringoFailure(timeout, 5000)).toEqual({ plain: "ringo did not answer in 5s", status: 504 });
  });
});
