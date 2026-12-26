export function parseApiCompareFromLogs(logs: string) {
  const results = new Map<
    string,
    {
      matched: number;
      total: number;
      percent: number;
      misplaced: number;
      missing: number;
    }
  >();

  // Match new method-centric format: "  arel  —  335/442 methods (75.8%)  |  files: 50/80"
  // Cells of varying number follow, "  |  6 misplaced" one of them when it is not 0.
  const reNew =
    /\s{2}([\w-]+)\s+—\s+(\d+)\/(\d+) methods \(([\d.]+)%\)\s+\|\s+files: (\d+)\/(\d+)(?:[^\n]*?\|[ \t]+(\d+) misplaced\b)?/g;
  // Also match old format for parsing historical CI logs
  const reOld =
    /\s{2}([\w-]+)\s+—\s+(\d+)\/(\d+) classes\/modules \(([\d.]+)%\)\s+\|\s+(\d+) misplaced\s+\|\s+(\d+) missing/g;

  let m;
  while ((m = reNew.exec(logs)) !== null) {
    if (m[1] === "Overall") continue;
    results.set(m[1], {
      matched: parseInt(m[2]),
      total: parseInt(m[3]),
      percent: parseFloat(m[4]),
      misplaced: m[7] ? parseInt(m[7]) : 0,
      missing: parseInt(m[3]) - parseInt(m[2]),
    });
  }
  // Fall back to old format if no new-format matches found
  if (results.size === 0) {
    while ((m = reOld.exec(logs)) !== null) {
      if (m[1] === "Overall") continue;
      results.set(m[1], {
        matched: parseInt(m[2]),
        total: parseInt(m[3]),
        percent: parseFloat(m[4]),
        misplaced: parseInt(m[5]),
        missing: parseInt(m[6]),
      });
    }
  }
  // Fall back to earliest format: "  arel: 100% (152/152)"
  // Use [a-z] to match only lowercase package names, skipping PascalCase class-level lines
  if (results.size === 0) {
    const reEarliest = / {2}([a-z][\w-]*): ([\d.]+)% \((\d+)\/(\d+)\)/g;
    while ((m = reEarliest.exec(logs)) !== null) {
      if (m[1] === "Overall") continue;
      results.set(m[1], {
        matched: parseInt(m[3]),
        total: parseInt(m[4]),
        percent: parseFloat(m[2]),
        misplaced: 0,
        missing: parseInt(m[4]) - parseInt(m[3]),
      });
    }
  }
  return results;
}
