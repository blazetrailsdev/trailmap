/**
 * Why ringo could not be reached, worded per cause from the error code so the
 * Rails twin (rails/lib/fleet/relay.rb, `unreachable_reason`) says the same:
 * `fetch` throws `fetch failed` with the code on `cause` (on `cause.errors[0]`
 * when happy eyeballs tried several addresses), Net::HTTP its own message.
 * The causes are refused, DNS, reset (or closed early) and TLS; anything else
 * is named by its code.
 */
const CAUSES: Record<string, string> = {
  ECONNREFUSED: "connection refused",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "host not found",
  EAI_NONAME: "host not found",
  EAI_FAIL: "host not found",
  ECONNRESET: "connection reset",
  EPIPE: "connection reset",
  UND_ERR_SOCKET: "connection reset",
  UND_ERR_CLOSED: "connection reset",
  EPROTO: "TLS failed",
};

/**
 * OpenSSL's X509 verify errors, which Node passes through as `code` (the
 * `tls` docs' list). Rails answers every `OpenSSL::SSL::SSLError` alike.
 */
const X509_CODES = new Set([
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_CRL", "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECRYPT_CRL_SIGNATURE", "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY", "CERT_SIGNATURE_FAILURE",
  "CRL_SIGNATURE_FAILURE", "CERT_NOT_YET_VALID", "CERT_HAS_EXPIRED", "CRL_NOT_YET_VALID", "CRL_HAS_EXPIRED",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD", "ERROR_IN_CERT_NOT_AFTER_FIELD", "ERROR_IN_CRL_LAST_UPDATE_FIELD",
  "ERROR_IN_CRL_NEXT_UPDATE_FIELD", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_CHAIN_TOO_LONG", "CERT_REVOKED",
  "INVALID_CA", "PATH_LENGTH_EXCEEDED", "INVALID_PURPOSE", "CERT_UNTRUSTED", "CERT_REJECTED", "HOSTNAME_MISMATCH",
]);

function codeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, errors } = error as { code?: unknown; errors?: unknown };
  if (typeof code === "string") return code;
  return Array.isArray(errors) ? codeOf(errors[0]) : null;
}

export function unreachableReason(error: unknown): string {
  const code = error instanceof Error ? codeOf(error.cause) : null;
  if (code === null) return error instanceof Error ? error.message : String(error);
  if (CAUSES[code]) return CAUSES[code];
  if (X509_CODES.has(code) || code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_")) return "TLS failed";
  return code;
}

/** 504 for a ringo that did not answer in time, 502 for one that could not be reached. */
export function ringoFailure(error: unknown, timeoutMs: number): { plain: string; status: number } {
  if (error instanceof Error && error.name === "TimeoutError") {
    return { plain: `ringo did not answer in ${timeoutMs / 1000}s`, status: 504 };
  }
  return { plain: `ringo is unreachable: ${unreachableReason(error)}`, status: 502 };
}
