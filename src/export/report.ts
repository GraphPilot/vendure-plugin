export type UncachedReason = 'custom-field' | 'plugin-field' | 'not-in-catalog-map' | 'price-guard';

export interface UncachedField {
  coordinate: string;
  reason: UncachedReason;
}

/** What the export left uncached or released, and why. */
export interface ExportReport {
  uncached: UncachedField[];
  released: string[];
  /** Mutations added by plugins: they keep GraphPilot's automatic invalidation. */
  mutationsWithAutomaticInvalidation: string[];
  warnings: string[];
}

/** Sorts report entries so the output is stable across runs. */
export function sortReport(report: ExportReport): ExportReport {
  return {
    uncached: [...report.uncached].sort(
      (a, b) => compare(a.coordinate, b.coordinate) || compare(a.reason, b.reason),
    ),
    released: [...new Set(report.released)].sort(compare),
    mutationsWithAutomaticInvalidation: [...report.mutationsWithAutomaticInvalidation].sort(
      compare,
    ),
    warnings: report.warnings,
  };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
