#!/usr/bin/env node
// Lists the request and response bodies whose schema is present in the first
// OpenAPI document and missing from the second; exits 1 if there is any.
//
//   node scripts/openapi-schema-loss.mjs <before.json> <after.json>

import { readFile } from "node:fs/promises";

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error("usage: openapi-schema-loss.mjs <before.json> <after.json>");
  process.exit(2);
}

/** Follows a local `$ref` such as `#/components/responses/Error`. */
function resolve(doc, node) {
  const ref = node?.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/")) return node;
  return ref.slice(2).split("/").reduce((at, key) => at?.[key.replace(/~1/g, "/").replace(/~0/g, "~")], doc);
}

/** `METHOD path request|response <status> <media type>` → has a schema. */
function bodies(doc) {
  const out = new Map();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const [method, op] of Object.entries(item ?? {})) {
      if (typeof op !== "object" || op === null) continue;
      const at = `${method.toUpperCase()} ${path}`;
      for (const [type, media] of Object.entries(resolve(doc, op.requestBody)?.content ?? {})) {
        out.set(`${at} request ${type}`, Boolean(media?.schema));
      }
      for (const [status, raw] of Object.entries(op.responses ?? {})) {
        const response = resolve(doc, raw);
        for (const [type, media] of Object.entries(response?.content ?? {})) {
          out.set(`${at} response ${status} ${type}`, Boolean(media?.schema));
        }
      }
    }
  }
  return out;
}

const [before, after] = await Promise.all(
  [beforePath, afterPath].map(async (p) => bodies(JSON.parse(await readFile(p, "utf8")))),
);
const lost = [...before].filter(([key, had]) => had && after.get(key) === false).map(([key]) => key);
const gone = [...before].filter(([key, had]) => had && !after.has(key)).map(([key]) => key);
for (const key of lost) console.log(`lost schema  ${key}`);
for (const key of gone) console.log(`gone         ${key}`);
console.error(`${lost.length} lost a schema; ${gone.length} gone from the second document (a removed route or renamed media type: check it was meant)`);
process.exit(lost.length || gone.length ? 1 : 0);
