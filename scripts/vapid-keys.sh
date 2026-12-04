#!/usr/bin/env bash
# A new VAPID key pair for web push, as the two settings trailmap reads
# (config/web-push.ts):
#
#   scripts/vapid-keys.sh
#   VAPID_PUBLIC_KEY=B...   the uncompressed P-256 point, base64url
#   VAPID_PRIVATE_KEY=...   the 32-byte scalar, base64url
#
# openssl only, so the box can run it with no node and no ruby (preview.sh
# does, once per preview). The DER of a P-256 private key is a fixed 121-byte
# layout (RFC 5915): the scalar is bytes 8-39 and the public point the last
# 65. Both are checked, so a different openssl encoding fails here and never
# becomes a key pair that cannot sign.
set -euo pipefail

der="$(mktemp)"
trap 'rm -f "$der"' EXIT
openssl ecparam -name prime256v1 -genkey -noout -outform DER -out "$der"

[ "$(wc -c <"$der")" -eq 121 ] || { echo "vapid-keys: unexpected key encoding from openssl" >&2; exit 1; }
[ "$(tail -c 65 "$der" | head -c 1 | od -An -tx1 | tr -d ' ')" = "04" ] ||
  { echo "vapid-keys: no uncompressed public point in the key" >&2; exit 1; }

b64url() { base64 -w0 | tr '+/' '-_' | tr -d '='; }
echo "VAPID_PUBLIC_KEY=$(tail -c 65 "$der" | b64url)"
echo "VAPID_PRIVATE_KEY=$(head -c 39 "$der" | tail -c 32 | b64url)"
