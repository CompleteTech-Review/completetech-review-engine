import type { LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import type { TestpilotChangedHunk, TestpilotHunkFile } from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

export const HUNK_EXCLUSIVE_SUITES_MAX_ASSOCIATIONS = 100_000;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Explicit mapping from a caller-identified test ID to its owning test suite ID. */
export interface TestpilotTestSuiteAssignment {
  readonly testId: string;
  readonly suiteId: string;
}

export interface TestpilotHunkExclusiveSuiteRange extends LineRange {
  readonly suiteId: string;
}

export interface TestpilotHunkSharedSuiteRange extends LineRange {
  readonly suiteIds: readonly string[];
}

export interface TestpilotHunkExclusiveSuitesEntry extends TestpilotChangedHunk {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly exclusiveLines: number;
  readonly sharedLines: number;
  readonly unobservedLines: number;
  readonly exclusiveRanges: readonly TestpilotHunkExclusiveSuiteRange[];
  readonly sharedRanges: readonly TestpilotHunkSharedSuiteRange[];
}

export interface TestpilotHunkExclusiveSuitesFile {
  readonly path: string;
  readonly hunks: readonly TestpilotHunkExclusiveSuitesEntry[];
}

export interface TestpilotHunkExclusiveSuitesResult {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly executionClaimed: false;
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly exclusiveLines: number;
    readonly sharedLines: number;
    readonly unobservedLines: number;
  };
  readonly files: readonly TestpilotHunkExclusiveSuitesFile[];
}

function sameSuiteIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function snapshotHunkFiles(
  changedFiles: readonly TestpilotHunkFile[],
): { path: string; hunks: TestpilotChangedHunk[] }[] {
  if (!Array.isArray(changedFiles)) throw new NormalizationError('invalid_changed_lines');
  const fileCount = changedFiles.length;
  if (!Number.isSafeInteger(fileCount) || fileCount < 0)
    throw new NormalizationError('invalid_changed_lines');
  const result: { path: string; hunks: TestpilotChangedHunk[] }[] = [];
  for (let fileIndex = 0; fileIndex < fileCount; fileIndex++) {
    if (!Object.hasOwn(changedFiles, fileIndex))
      throw new NormalizationError('invalid_changed_lines');
    const file = changedFiles[fileIndex];
    if (!file) throw new NormalizationError('invalid_changed_lines');
    const path = file.path;
    const sourceHunks = file.hunks;
    if (!Array.isArray(sourceHunks)) throw new NormalizationError('invalid_changed_lines');
    const hunkCount = sourceHunks.length;
    if (!Number.isSafeInteger(hunkCount) || hunkCount < 0)
      throw new NormalizationError('invalid_changed_lines');
    const identities = new Set<string>();
    const hunks: TestpilotChangedHunk[] = [];
    for (let hunkIndex = 0; hunkIndex < hunkCount; hunkIndex++) {
      if (!Object.hasOwn(sourceHunks, hunkIndex))
        throw new NormalizationError('invalid_changed_lines');
      const sourceHunk = sourceHunks[hunkIndex];
      if (!sourceHunk) throw new NormalizationError('invalid_changed_lines');
      const id = sourceHunk.id;
      const start = sourceHunk.start;
      const end = sourceHunk.end;
      if (
        typeof id !== 'string' ||
        !ID_PATTERN.test(id) ||
        identities.has(id) ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 1 ||
        end < start
      )
        throw new NormalizationError('invalid_changed_lines');
      identities.add(id);
      hunks.push({ id, start, end });
    }
    hunks.sort((a, b) => a.start - b.start || a.end - b.end || compare(a.id, b.id));
    for (let i = 1; i < hunks.length; i++) {
      if (hunks[i]!.start <= hunks[i - 1]!.end)
        throw new NormalizationError('invalid_changed_lines');
    }
    result.push({ path, hunks });
  }
  return result;
}

function snapshotReports(reports: readonly TestCoverageReport[]): TestCoverageReport[] {
  if (!Array.isArray(reports)) throw new NormalizationError('invalid_input');
  const reportCount = reports.length;
  if (!Number.isSafeInteger(reportCount) || reportCount < 0)
    throw new NormalizationError('invalid_input');
  const captured: TestCoverageReport[] = [];
  for (let i = 0; i < reportCount; i++) {
    if (!Object.hasOwn(reports, i)) throw new NormalizationError('invalid_input');
    const report = reports[i];
    if (!report) throw new NormalizationError('invalid_input');
    const repositoryRoot = report.repositoryRoot;
    captured.push({
      binding: report.binding,
      testId: report.testId,
      attribution: report.attribution,
      format: report.format,
      provenance: report.provenance,
      bytes: report.bytes,
      ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
    });
  }
  return captured;
}

function snapshotAssignments(
  assignments: readonly TestpilotTestSuiteAssignment[],
): Map<string, string> {
  if (!Array.isArray(assignments)) throw new NormalizationError('invalid_input');
  const count = assignments.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > HUNK_EXCLUSIVE_SUITES_MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  const suiteByTest = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(assignments, i)) throw new NormalizationError('invalid_input');
    const entry = assignments[i];
    if (!entry || typeof entry !== 'object') throw new NormalizationError('invalid_input');
    const testId = entry.testId;
    const suiteId = entry.suiteId;
    if (
      typeof testId !== 'string' ||
      !ID_PATTERN.test(testId) ||
      typeof suiteId !== 'string' ||
      !ID_PATTERN.test(suiteId) ||
      suiteByTest.has(testId)
    )
      throw new NormalizationError('invalid_input');
    suiteByTest.set(testId, suiteId);
  }
  return suiteByTest;
}

/**
 * Classifies covered changed lines within caller-identified diff hunks into lines
 * supported exclusively by one test suite versus multiple test suites.
 *
 * Requires an explicit complete test-to-suite assignment covering every supplied
 * per-test report, preserves adjacent hunk boundaries, counts overlapping coverage
 * once, keeps `evidenceLevel: 'model_inferred'`, and makes no claim of test execution.
 */
export function buildTestpilotHunkExclusiveSuites(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
  assignments: readonly TestpilotTestSuiteAssignment[],
): TestpilotHunkExclusiveSuitesResult {
  const hunkFiles = snapshotHunkFiles(changedFiles);
  const suiteByTest = snapshotAssignments(assignments);
  const capturedReports = snapshotReports(reports);

  for (const report of capturedReports) {
    if (typeof report.testId !== 'string' || !suiteByTest.has(report.testId))
      throw new NormalizationError('invalid_input');
  }

  // The mapper validates paths, file uniqueness, report bindings, provenance, and coverage bounds once.
  const lineMap = buildTestpilotLineMap(
    binding,
    hunkFiles.map(({ path, hunks }) => ({ path, lines: hunks })),
    capturedReports,
  );

  let emittedAssociations = 0;
  function countAssociations(delta: number): void {
    emittedAssociations += delta;
    if (emittedAssociations > HUNK_EXCLUSIVE_SUITES_MAX_ASSOCIATIONS)
      throw new NormalizationError('size_limit');
  }

  let totalChanged = 0;
  let totalCovered = 0;
  let totalExclusive = 0;
  let totalShared = 0;
  let totalUnobserved = 0;

  const files: TestpilotHunkExclusiveSuitesFile[] = hunkFiles
    .sort((a, b) => compare(a.path, b.path))
    .map((file, fileIndex) => {
      const mapped = lineMap.files[fileIndex];
      if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');

      let rangeIndex = 0;
      const hunks: TestpilotHunkExclusiveSuitesEntry[] = file.hunks.map((hunk) => {
        const exclusiveRanges: { start: number; end: number; suiteId: string }[] = [];
        const sharedRanges: { start: number; end: number; suiteIds: readonly string[] }[] = [];
        let exclusiveLines = 0;
        let sharedLines = 0;

        while (rangeIndex < mapped.covered.length && mapped.covered[rangeIndex]!.end < hunk.start)
          rangeIndex++;

        for (let i = rangeIndex; i < mapped.covered.length; i++) {
          const range = mapped.covered[i]!;
          if (range.start > hunk.end) break;
          const start = Math.max(hunk.start, range.start);
          const end = Math.min(hunk.end, range.end);
          const length = end - start + 1;

          const suiteSet = new Set<string>();
          for (const testId of range.testIds) {
            const suiteId = suiteByTest.get(testId);
            if (suiteId === undefined) throw new NormalizationError('invalid_input');
            suiteSet.add(suiteId);
          }
          const suiteIds = [...suiteSet].sort(compare);

          if (suiteIds.length === 1) {
            const suiteId = suiteIds[0]!;
            const last = exclusiveRanges[exclusiveRanges.length - 1];
            if (last && last.end + 1 === start && last.suiteId === suiteId) {
              last.end = end;
            } else {
              countAssociations(1);
              exclusiveRanges.push({ start, end, suiteId });
            }
            exclusiveLines += length;
          } else {
            const last = sharedRanges[sharedRanges.length - 1];
            if (last && last.end + 1 === start && sameSuiteIds(last.suiteIds, suiteIds)) {
              last.end = end;
            } else {
              countAssociations(suiteIds.length);
              sharedRanges.push({ start, end, suiteIds: Object.freeze(suiteIds) });
            }
            sharedLines += length;
          }
        }

        const changedLines = hunk.end - hunk.start + 1;
        const coveredLines = exclusiveLines + sharedLines;
        const unobservedLines = changedLines - coveredLines;

        totalChanged += changedLines;
        totalCovered += coveredLines;
        totalExclusive += exclusiveLines;
        totalShared += sharedLines;
        totalUnobserved += unobservedLines;

        return Object.freeze({
          id: hunk.id,
          start: hunk.start,
          end: hunk.end,
          changedLines,
          coveredLines,
          exclusiveLines,
          sharedLines,
          unobservedLines,
          exclusiveRanges: Object.freeze(exclusiveRanges.map((entry) => Object.freeze(entry))),
          sharedRanges: Object.freeze(sharedRanges.map((entry) => Object.freeze(entry))),
        });
      });

      return Object.freeze({
        path: file.path,
        hunks: Object.freeze(hunks),
      });
    });

  if (
    totalChanged !== lineMap.summary.changedLines ||
    totalCovered !== lineMap.summary.coveredLines ||
    totalExclusive + totalShared !== totalCovered ||
    totalCovered + totalUnobserved !== totalChanged
  )
    throw new NormalizationError('invalid_changed_lines');

  return Object.freeze({
    binding: Object.freeze({ ...lineMap.binding }),
    evidenceLevel: 'model_inferred',
    executionClaimed: false,
    summary: Object.freeze({
      changedLines: totalChanged,
      coveredLines: totalCovered,
      exclusiveLines: totalExclusive,
      sharedLines: totalShared,
      unobservedLines: totalUnobserved,
    }),
    files: Object.freeze(files),
  });
}
