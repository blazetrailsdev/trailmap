import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// preview.sh cannot call scripts/vapid-keys.sh (btwhooks feeds it to bash on
// stdin, and a fork's copy must not run on the host), so it carries the same
// lines in a function. These hold the two copies together.
describe("scripts/vapid-keys.sh", () => {
  const script = read("scripts/vapid-keys.sh");
  const body = script.slice(script.indexOf("set -euo pipefail"));

  it("is the body of preview.sh's vapidKeys, line for line", () => {
    const fn = /^vapidKeys\(\) \(\n([\s\S]*?)^\)$/m.exec(read("scripts/preview.sh"));
    expect(fn).not.toBeNull();
    const dedented = fn![1].replace(/^ {2}/gm, "");
    expect(dedented).toBe(body);
  });

  it("writes a P-256 public point and a 32-byte scalar, base64url", () => {
    const out = execFileSync(new URL("../../scripts/vapid-keys.sh", import.meta.url).pathname, { encoding: "utf8" });
    const pair = Object.fromEntries(out.trim().split("\n").map((line) => line.split("=", 2)));
    expect(Object.keys(pair)).toEqual(["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]);
    const publicKey = Buffer.from(pair.VAPID_PUBLIC_KEY, "base64url");
    expect(publicKey).toHaveLength(65);
    expect(publicKey[0]).toBe(4);
    expect(Buffer.from(pair.VAPID_PRIVATE_KEY, "base64url")).toHaveLength(32);
  });
});
