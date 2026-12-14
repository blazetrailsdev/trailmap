/**
 * How long GitHub gets to create a merge's runs, and to list a finished run's
 * jobs, before an empty answer is believed.
 */
export const SETTLE_MS = 6 * 60 * 60 * 1000;

/**
 * True when what GitHub just answered for a merge commit is final: the merge is
 * old enough that its runs exist if they ever will, and every run finished long
 * enough ago that its jobs are listed. An unreadable date is never final.
 */
export function isSettledMerge(
  mergedAt: string | null,
  runs: { status: string | null; updated_at: string | null }[],
  now = Date.now(),
): boolean {
  const settled = (at: string | null) => at !== null && now - Date.parse(at) >= SETTLE_MS;
  return settled(mergedAt) && runs.every((r) => r.status === "completed" && settled(r.updated_at));
}
