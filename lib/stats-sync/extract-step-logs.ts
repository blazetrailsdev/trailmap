import { classifyCompareStep } from "./classify-compare-step.ts";

export function extractStepLogs(rawLog: string): Map<string, string> {
  const steps = new Map<string, string>();

  // Collect ALL ##[group] positions as step boundaries (not just "Run" groups).
  // This prevents the last comparison step from including post-job cleanup noise.
  const allGroups: number[] = [];
  const groupPattern = /##\[group\]/g;
  let gm;
  while ((gm = groupPattern.exec(rawLog)) !== null) {
    allGroups.push(gm.index);
  }

  // Find comparison steps by matching "##[group]Run <command>"
  const runPattern = /##\[group\]Run (.+)/g;
  let m;
  while ((m = runPattern.exec(rawLog)) !== null) {
    const command = m[1].trim();
    const stepName = classifyCompareStep(command);

    if (!stepName) continue;

    // End boundary is the next ##[group] (any kind), not just the next "Run".
    // For the last step, fall back to "Post job cleanup." as the boundary.
    const stepStart = m.index;
    const nextGroup = allGroups.find((pos) => pos > stepStart);
    let stepEnd: number;
    if (nextGroup) {
      stepEnd = nextGroup;
    } else {
      const cleanupIdx = rawLog.indexOf("Post job cleanup.", stepStart);
      stepEnd = cleanupIdx !== -1 ? cleanupIdx : rawLog.length;
    }
    const stepContent = rawLog.slice(stepStart, stepEnd);

    const cleaned = stepContent
      .split("\n")
      .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, ""))
      .join("\n")
      .trim();

    steps.set(stepName, cleaned);
  }

  return steps;
}
