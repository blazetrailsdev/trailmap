#!/usr/bin/env node
// Benchmarks the trails app against its Rails twin on the same pages.
//
// Both apps read the same tasks database and hub Postgres, so the same path
// asks each for the same work. Requests go to the apps' container listeners
// directly, past nginx and SSO, so what is timed is the app.
//
//   node scripts/bench-rails-vs-trails.mjs [--samples 30] [--concurrency 8]
//        [--seconds 10] [--json out.json] [--only /backlog,/rfcs]
//        [--allow-mixed-sha]
//
// It refuses to run when the two containers' GIT_REV differ: a comparison of
// trails main against a stale twin measures the drift, not the frameworks
// (trails-audits-page-is-5x-slower-than-rails was that). --allow-mixed-sha
// runs anyway and records both shas in the output.
//
// Listeners come from `dokku network:report <app>`; override with
// TRAILS_URL / RAILS_URL. Memory comes from `docker stats` when it can run.
//
// For each page: a warm-up, then `samples` requests one at a time (latency
// percentiles), then `concurrency` clients for `seconds` (throughput, and
// latency under load). Pages are run one app at a time, alternating, so a
// busy moment on the machine lands on both rather than skewing one.

import { execFile, execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PAGES = [
  "/up",
  "/",
  "/dashboard",
  "/audits",
  "/rfcs",
  "/rfc/0061-ci-failures",
  "/story/deploy-from-the-ci-built-image",
  "/backlog",
  "/search?q=merge",
  "/graphs/parity/data",
];

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]?.startsWith("--") ? true : all[i + 1] ?? true]);
    return acc;
  }, []),
);
const SAMPLES = Number(args.samples ?? 30);
const CONCURRENCY = Number(args.concurrency ?? 8);
const SECONDS = Number(args.seconds ?? 10);
if (args.json === true) {
  console.error("--json needs a file name");
  process.exit(2);
}
const pages = args.only ? String(args.only).split(",") : PAGES;

function listener(app) {
  // Needs root on the box; set TRAILS_URL and RAILS_URL to run without it.
  const out = execFileSync("dokku", ["network:report", app, "--network-web-listeners"], { encoding: "utf8" }).trim();
  return `http://${out.split(/\s+/)[0]}`;
}
const APPS = {
  trails: { url: process.env.TRAILS_URL || listener("trailmap"), container: "trailmap.web.1" },
  rails: { url: process.env.RAILS_URL || listener("trailmap-rails"), container: "trailmap-rails.web.1" },
};

async function hit(base, path) {
  const t0 = performance.now();
  const res = await fetch(base + path, { redirect: "manual" });
  const body = await res.arrayBuffer();
  return { ms: performance.now() - t0, status: res.status, bytes: body.byteLength };
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const summarize = (ms) => {
  const s = [...ms].sort((a, b) => a - b);
  return { n: s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), max: s.at(-1) };
};

// Async: `docker stats` takes about two seconds, and a synchronous call would
// stall every client in the load phase while it ran.
async function memMiB(container) {
  try {
    const { stdout: out } = await execFileAsync("docker", ["stats", "--no-stream", "--format", "{{.MemUsage}}", container]);
    const [num, unit] = out.trim().split(" / ")[0].match(/([\d.]+)(\w+)/).slice(1);
    return Number(num) * ({ KiB: 1 / 1024, MiB: 1, GiB: 1024 }[unit] ?? 1);
  } catch {
    return null;
  }
}

async function sequential(base, path) {
  for (let i = 0; i < 3; i++) await hit(base, path); // warm-up
  const ms = [];
  let first;
  for (let i = 0; i < SAMPLES; i++) {
    const r = await hit(base, path);
    first ??= r;
    ms.push(r.ms);
  }
  return { ...summarize(ms), status: first.status, bytes: first.bytes };
}

async function underLoad(base, path, container) {
  const ms = [];
  let errors = 0;
  const end = performance.now() + SECONDS * 1000;
  let peak = 0;
  let sampling = true;
  const sampler = (async () => {
    // No docker, or no access (three failures in a row): stop rather than
    // spawn in a loop beside the apps being measured. A single transient
    // failure only skips that sample.
    let failures = 0;
    while (sampling && failures < 3) {
      const m = await memMiB(container);
      if (m == null) failures++;
      else {
        failures = 0;
        peak = Math.max(peak, m);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (performance.now() < end) {
        try {
          const r = await hit(base, path);
          if (r.status >= 500) errors++;
          ms.push(r.ms);
        } catch {
          errors++;
        }
      }
    }),
  );
  sampling = false;
  await sampler;
  return { ...summarize(ms), rps: ms.length / SECONDS, errors, peakMiB: peak || null };
}

// The commit each container was released from, as dokku set it in its env.
function gitRev(container) {
  try {
    const env = execFileSync("docker", ["inspect", container, "--format", "{{range .Config.Env}}{{println .}}{{end}}"], { encoding: "utf8" });
    return env.match(/^GIT_REV=(\S+)$/m)?.[1] ?? null;
  } catch {
    return null;
  }
}
const shas = { trails: gitRev(APPS.trails.container), rails: gitRev(APPS.rails.container) };
if (!shas.trails || !shas.rails) {
  console.warn(`warning: cannot read both apps' GIT_REV (trails ${shas.trails ?? "?"}, rails ${shas.rails ?? "?"}); the two may be on different commits.`);
} else if (shas.trails !== shas.rails) {
  const message = `trailmap runs ${shas.trails} but trailmap-rails runs ${shas.rails}: redeploy the twin (scripts/deploy.sh) before comparing them.`;
  if (!args["allow-mixed-sha"]) {
    console.error(`refusing: ${message} --allow-mixed-sha runs anyway.`);
    process.exit(1);
  }
  console.warn(`warning: ${message}`);
}

const fmt = (n) => (n == null ? "—" : n >= 100 ? n.toFixed(0) : n.toFixed(1));
const results = { at: new Date().toISOString(), samples: SAMPLES, concurrency: CONCURRENCY, seconds: SECONDS, shas, apps: {}, pages: {} };
for (const [name, a] of Object.entries(APPS)) results.apps[name] = { url: a.url, idleMiB: await memMiB(a.container) };

for (const path of pages) {
  results.pages[path] = {};
  for (const name of ["trails", "rails"]) {
    const { url, container } = APPS[name];
    process.stderr.write(`${path} on ${name}… `);
    // An app that is down or a wrong URL fails the run at once, by design:
    // a table with one side missing compares nothing.
    const seq = await sequential(url, path);
    const load = seq.status < 400 ? await underLoad(url, path, container) : null;
    results.pages[path][name] = { seq, load };
    process.stderr.write(`p50 ${fmt(seq.p50)} ms\n`);
  }
}

const rows = [["page", "status t/r", "p50 ms t/r", "p95 ms t/r", "ratio p50", `rps@${CONCURRENCY} t/r`, `p95@${CONCURRENCY} t/r`, "peak MiB t/r"]];
for (const [path, { trails: t, rails: r }] of Object.entries(results.pages)) {
  rows.push([
    path,
    `${t.seq.status}/${r.seq.status}`,
    `${fmt(t.seq.p50)}/${fmt(r.seq.p50)}`,
    `${fmt(t.seq.p95)}/${fmt(r.seq.p95)}`,
    t.seq.status === r.seq.status ? `${(r.seq.p50 / t.seq.p50).toFixed(1)}×` : "—",
    `${fmt(t.load?.rps)}/${fmt(r.load?.rps)}`,
    `${fmt(t.load?.p95)}/${fmt(r.load?.p95)}`,
    `${fmt(t.load?.peakMiB)}/${fmt(r.load?.peakMiB)}`,
  ]);
}
const widths = rows[0].map((_, c) => Math.max(...rows.map((row) => row[c].length)));
console.log(`\nidle memory MiB: trails ${fmt(results.apps.trails.idleMiB)}, rails ${fmt(results.apps.rails.idleMiB)}`);
console.log("ratio = rails p50 / trails p50 (above 1× means trails is faster)\n");
for (const row of rows) console.log(row.map((cell, c) => cell.padEnd(widths[c])).join("  "));
if (args.json) await writeFile(args.json, JSON.stringify(results, null, 2));
