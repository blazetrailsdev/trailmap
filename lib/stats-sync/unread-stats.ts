import { RunCoverage } from "../../app/models/stats-sync/run-coverage.ts";

/** A commit whose compare stats no run could read yet, and why. */
export interface UnreadStats {
  sha: string;
  prNumber: number;
  problem: string;
}

/** The unread commits whose current problem no mail has reported. */
export async function unmailedUnreadStats(): Promise<UnreadStats[]> {
  const rows = await RunCoverage.where({ scope: "unread" })
    .where("mailed_reason IS NOT reason")
    .order({ pr_number: "desc" })
    .toArray();
  return rows.map((row) => ({
    sha: String(row.merge_commit_sha),
    prNumber: Number(row.pr_number),
    problem: String(row.reason),
  }));
}

/** Records that `commits` were mailed. Called only once the mail is delivered, so a failed one is sent by the next run. */
export async function markUnreadStatsMailed(commits: UnreadStats[]): Promise<void> {
  await RunCoverage.transaction(async () => {
    for (const { sha, problem } of commits) {
      await RunCoverage.where({ merge_commit_sha: sha, scope: "unread" }).updateAll({ mailed_reason: problem });
    }
  });
}
