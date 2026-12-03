# Benchmarking trails against the Rails twin

`scripts/bench-rails-vs-trails.mjs` times the trails app and trailmap-rails on
the same pages, on the box, against the same tasks database and hub.

```sh
sudo node scripts/bench-rails-vs-trails.mjs --json /tmp/bench-$(date +%F).json
TRAILS_URL=http://172.17.0.5:5000 RAILS_URL=http://172.17.0.6:3000 \
  node scripts/bench-rails-vs-trails.mjs --only /audits,/backlog --seconds 5
```

- **Listeners.** Requests go to each container's web listener, past nginx and
  SSO. The script reads them with `dokku network:report`, which needs root;
  they change on every deploy, so without root pass `TRAILS_URL` and
  `RAILS_URL` from a fresh `dokku network:report <app> --network-web-listeners`.
- **Options.** `--samples` sequential requests (default 30) after three
  warm-ups; then `--concurrency` clients (default 8) for `--seconds` (default
  10); `--only` a comma list of paths; `--json <file>` keeps the full result.
- **Memory** is sampled with `docker stats` in the background while the load
  runs (a synchronous call stalled every client). Without docker access the
  column reads `—`.

## Reading the table

| column | meaning |
| --- | --- |
| `status t/r` | trails / rails status of the first sequential request; a mismatch is a parity defect, and its ratio is `—` |
| `p50 ms`, `p95 ms` | sequential latency |
| `ratio p50` | rails p50 / trails p50: above 1× trails is faster |
| `rps@8`, `p95@8` | throughput and latency with 8 clients |
| `peak MiB` | the container's peak memory during the load phase |

Keep the `--json` output of each run next to the trails version it measured
(`package.json`), so a bump's effect is a diff of two files.

## Caveat: the stats database differs

`STATS_DB` is `stats-job.db` for trails and `stats.db` for Rails, so pages that
read stats (`/graphs/*`, the dashboard's counters) do not do identical work.
Compare those pages' ratios with that in mind, or point both apps at one file
before a run that needs them equal.
