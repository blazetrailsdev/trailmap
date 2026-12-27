import type { MessageDelivery } from "@blazetrails/actionmailer";
import type { MissingCompareData } from "../../lib/stats-sync/missing-compare-data.ts";
import type { SummarylessArtifact } from "../../lib/stats-sync/sync.ts";
import type { UnreadStats } from "../../lib/stats-sync/unread-stats.ts";
import { ApplicationMailer } from "./application-mailer.ts";

/** A package with no compare data, and the repository it is in. */
export interface RepositoryMissingCompareData extends MissingCompareData {
  repository: string;
}

/** What a finished `StatsSyncJob` run reports. A failed run is `OpsMailer#jobFailed`'s. */
export class StatsSyncMailer extends ApplicationMailer {
  // The class-level action call Base's methodMissing answers; untyped until
  // actionmailer-smtp-settings-typed-and-railtie.
  declare static summarylessArtifacts: (report: { to: string; artifacts: SummarylessArtifact[] }) => MessageDelivery;
  declare static missingCompareData: (report: { to: string; packages: RepositoryMissingCompareData[] }) => MessageDelivery;
  declare static unreadStats: (report: { to: string; commits: UnreadStats[] }) => MessageDelivery;

  /** Commits whose full job succeeded and whose compare stats the sync could not read. */
  unreadStats(report: { to: string; commits: UnreadStats[] }): ReturnType<ApplicationMailer["mail"]> {
    const lines = report.commits.map((c) => `${c.repository}#${c.prNumber} (${c.sha}): ${c.problem}`);
    return this.mail({
      to: report.to,
      from: report.to,
      subject: `[stats-sync] ${report.commits.length} ${report.commits.length === 1 ? "commit has" : "commits have"} no compare stats`,
      body: `The sync reads a commit's compare stats from parity-stats.v1.json in its parity-outputs artifact. Later runs retry these commits, newer untried ones first, and do not mail them again for the same problem:\n\n${lines.join("\n")}\n`,
    });
  }

  /** The packages a finished sync left with "no data" tiles and no reason. */
  missingCompareData(report: { to: string; packages: RepositoryMissingCompareData[] }): ReturnType<ApplicationMailer["mail"]> {
    const lines = report.packages.map((p) => `${p.repository} ${p.package}: no ${p.missing.join(" or ")} rows`);
    return this.mail({
      to: report.to,
      from: report.to,
      subject: `[stats-sync] ${report.packages.length} ${report.packages.length === 1 ? "package has" : "packages have"} no compare data`,
      body: `These packages have a Rails counterpart, no rows under their compare keys, and no "Not in parity" reason:\n\n${lines.join("\n")}\n`,
    });
  }

  /** Downloaded parity-outputs artifacts with no package summary where the sync looks for one. */
  summarylessArtifacts(report: { to: string; artifacts: SummarylessArtifact[] }): ReturnType<ApplicationMailer["mail"]> {
    const lines = report.artifacts.map(
      (a) => `${a.repository}#${a.prNumber} (${a.sha}): ${a.entries.join(", ") || "(empty)"}`,
    );
    return this.mail({
      to: report.to,
      from: report.to,
      subject: `[stats-sync] ${report.artifacts.length} parity-outputs ${report.artifacts.length === 1 ? "artifact has" : "artifacts have"} no package summary`,
      body: `These commits are recorded as missing and will not be retried. If the repository moved package-summary.json, add its new path to lib/stats-sync/repository-layout.ts. Each artifact's top-level entries:\n\n${lines.join("\n")}\n`,
    });
  }
}
