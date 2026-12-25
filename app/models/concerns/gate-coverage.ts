/** One gate's `coverage` entry in trails' package summary (`packages/parity/lib/package-summary.ts`). */
export interface CoverageEntry {
  state: "enrolled" | "not-enrolled" | "not-run";
  /** What enrols the package in the gate (`paramNames`, `compareApi`), or null. */
  enrollment: string | null;
}

/** The marks whose gate goes by another name in `coverage`. */
const MARK_GATES: Record<string, string> = {
  extraSurfaceNovel: "extraSurface",
  extraSurfaceTotal: "extraSurface",
};

/**
 * What a page says in place of `gate`'s missing or zero figure: "not enrolled"
 * or "not run", "0" for an enrolled extra-surface mark with no row, which is
 * pinned at 0, and null where `coverage` explains nothing, as on a commit
 * synced before trails emitted it. `gate` may be a mark's name.
 */
export function gateNote(this: { coverage?: string | null }, gate: string): string | null {
  if (this.coverage == null) return null;
  const key = MARK_GATES[gate] ?? gate;
  const { state } = (JSON.parse(this.coverage) as Record<string, CoverageEntry>)[key] ?? {};
  if (state === "not-enrolled") return "not enrolled";
  if (state === "not-run") return "not run";
  return state === "enrolled" && key === "extraSurface" ? "0" : null;
}

export const GateCoverage = { gateNote };
