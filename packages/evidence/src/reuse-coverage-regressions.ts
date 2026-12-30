/** Offline before/after comparison for caller-normalized REUSE file coverage. */

import {
  evaluateReuseFileCoverage,
  type ReuseFileCoverageInput,
  type ReuseFileCoverageResult,
  type ReuseToolProvenance,
} from './reuse-file-coverage.js';

export const REUSE_COVERAGE_REGRESSIONS_VERSION = '1.0.0' as const;
const MAX_RENAMES = 10_000;

export interface ReuseRenameMapping {
  /** Caller-verified old path. */
  readonly from: string;
  /** Caller-verified new path. */
  readonly to: string;
}

export interface ReuseCoverageRegressionsInput {
  readonly before: ReuseFileCoverageInput;
  readonly after: ReuseFileCoverageInput;
  readonly renames?: readonly ReuseRenameMapping[];
}

export type ReuseCoverageRegressionKind =
  'coverage-lost' | 'newly-uncovered' | 'persistent-gap' | 'uncertain';

export interface ReuseCoverageRegression {
  readonly kind: ReuseCoverageRegressionKind;
  readonly beforePath: string | null;
  readonly afterPath: string;
  readonly beforeStatus: string | null;
  readonly afterStatus: string;
}

export interface ReuseCoverageRegressionDiagnostic {
  readonly code: 'ambiguous-rename-mapping';
  readonly from: string;
  readonly to: string;
}

export interface ReuseCoverageRegressionsResult {
  readonly validatorVersion: typeof REUSE_COVERAGE_REGRESSIONS_VERSION;
  readonly provenance: {
    readonly before: ReuseToolProvenance;
    readonly after: ReuseToolProvenance;
  };
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly before: ReuseFileCoverageResult;
  readonly after: ReuseFileCoverageResult;
  readonly regressions: readonly ReuseCoverageRegression[];
  readonly diagnostics: readonly ReuseCoverageRegressionDiagnostic[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function gap(status: string | undefined): boolean {
  return status !== undefined && status !== 'covered';
}

/** Compares two explicit inventories. Rename mappings are hints only when both endpoints are unambiguous. */
export function compareReuseFileCoverage(
  input: ReuseCoverageRegressionsInput,
): ReuseCoverageRegressionsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = evaluateReuseFileCoverage(input.before);
  const after = evaluateReuseFileCoverage(input.after);
  const renames = input.renames ?? [];
  if (!Array.isArray(renames) || renames.length > MAX_RENAMES) throw new Error('invalid input');

  const beforePaths = new Set(before.files.map((file) => file.path));
  const afterPaths = new Set(after.files.map((file) => file.path));
  const candidates: ReuseRenameMapping[] = [];
  for (let i = 0; i < renames.length; i++) {
    if (!Object.hasOwn(renames, i)) throw new Error('invalid input');
    const mapping = renames[i];
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      typeof mapping.from !== 'string' ||
      typeof mapping.to !== 'string'
    ) {
      throw new Error('invalid input');
    }
    candidates.push({ from: mapping.from, to: mapping.to });
  }
  const fromCounts = new Map<string, number>();
  const toCounts = new Map<string, number>();
  for (const mapping of candidates) {
    fromCounts.set(mapping.from, (fromCounts.get(mapping.from) ?? 0) + 1);
    toCounts.set(mapping.to, (toCounts.get(mapping.to) ?? 0) + 1);
  }
  const accepted = new Map<string, string>();
  const diagnostics: ReuseCoverageRegressionDiagnostic[] = [];
  for (const mapping of candidates) {
    const ambiguous =
      fromCounts.get(mapping.from) !== 1 ||
      toCounts.get(mapping.to) !== 1 ||
      !beforePaths.has(mapping.from) ||
      !afterPaths.has(mapping.to) ||
      (afterPaths.has(mapping.from) && mapping.from !== mapping.to) ||
      (beforePaths.has(mapping.to) && mapping.from !== mapping.to);
    if (ambiguous) diagnostics.push({ code: 'ambiguous-rename-mapping', ...mapping });
    else accepted.set(mapping.from, mapping.to);
  }
  diagnostics.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to));

  const beforeByPath = new Map(before.files.map((file) => [file.path, file]));
  const afterByPath = new Map(after.files.map((file) => [file.path, file]));
  const consumedAfter = new Set<string>();
  const rows: ReuseCoverageRegression[] = [];
  const beforeToAfter = new Map<string, string>();
  for (const path of beforePaths) beforeToAfter.set(path, accepted.get(path) ?? path);

  for (const [beforePath, afterPath] of beforeToAfter) {
    const prior = beforeByPath.get(beforePath)!;
    const current = afterByPath.get(afterPath);
    if (!current) continue;
    consumedAfter.add(afterPath);
    if (!gap(current.status)) continue;
    if (!gap(prior.status)) {
      const certain =
        before.complete &&
        after.complete &&
        before.evidenceLevel === 'static_tool' &&
        after.evidenceLevel === 'static_tool';
      rows.push({
        kind: certain ? 'coverage-lost' : 'uncertain',
        beforePath,
        afterPath,
        beforeStatus: prior.status,
        afterStatus: current.status,
      });
    } else {
      rows.push({
        kind: 'persistent-gap',
        beforePath,
        afterPath,
        beforeStatus: prior.status,
        afterStatus: current.status,
      });
    }
  }
  for (const current of after.files) {
    if (consumedAfter.has(current.path) || !gap(current.status)) continue;
    const certain =
      before.complete &&
      after.complete &&
      before.evidenceLevel === 'static_tool' &&
      after.evidenceLevel === 'static_tool';
    rows.push({
      kind: certain ? 'newly-uncovered' : 'uncertain',
      beforePath: null,
      afterPath: current.path,
      beforeStatus: null,
      afterStatus: current.status,
    });
  }
  rows.sort(
    (a, b) =>
      cmp(a.afterPath, b.afterPath) ||
      cmp(a.kind, b.kind) ||
      cmp(a.beforePath ?? '', b.beforePath ?? ''),
  );
  return {
    validatorVersion: REUSE_COVERAGE_REGRESSIONS_VERSION,
    provenance: { before: before.provenance, after: after.provenance },
    evidenceLevel:
      before.evidenceLevel === 'static_tool' && after.evidenceLevel === 'static_tool'
        ? 'static_tool'
        : 'model_inferred',
    before,
    after,
    regressions: rows,
    diagnostics,
  };
}
