import { NormalizationError } from './sarif.js';
import type { TestpilotChangedHunk, TestpilotHunkFile } from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const MAX_ASSOCIATIONS = 100_000;
const HUNK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface TestpilotWholeHunkTestSupport {
  readonly testId: string;
  readonly coveredLines: number;
  readonly complete: boolean;
}

export interface TestpilotWholeHunkEntry extends TestpilotChangedHunk {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly completeTestIds: readonly string[];
  readonly partialTestIds: readonly string[];
  readonly tests: readonly TestpilotWholeHunkTestSupport[];
}

export interface TestpilotWholeHunkFile {
  readonly path: string;
  readonly hunks: readonly TestpilotWholeHunkEntry[];
}

export interface TestpilotWholeHunkSupport {
  readonly binding: LineMapBinding;
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly hunkCount: number;
    readonly wholeHunkCount: number;
  };
  readonly files: readonly TestpilotWholeHunkFile[];
}

/**
 * Projects per-test coverage from `buildTestpilotLineMap` onto caller-identified
 * diff hunks, distinguishing tests covering the entire hunk from tests covering
 * only part of it.
 *
 * Intersects sorted, disjoint coverage spans directly with each hunk boundary so
 * each changed line is counted once per test without expanding large ranges.
 * Makes no inference about test success, failure or automatic suite selection.
 */
export function buildTestpilotWholeHunkSupport(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): TestpilotWholeHunkSupport {
  if (!Array.isArray(changedFiles)) throw new NormalizationError('invalid_changed_lines');
  const mapperInput: { path: string; hunks: TestpilotChangedHunk[] }[] = [];
  for (let fileIndex = 0; fileIndex < changedFiles.length; fileIndex++) {
    if (!Object.hasOwn(changedFiles, fileIndex))
      throw new NormalizationError('invalid_changed_lines');
    const file = changedFiles[fileIndex];
    if (!file || !Array.isArray(file.hunks)) throw new NormalizationError('invalid_changed_lines');
    const identities = new Set<string>();
    const hunks: TestpilotChangedHunk[] = [];
    for (let hunkIndex = 0; hunkIndex < file.hunks.length; hunkIndex++) {
      if (!Object.hasOwn(file.hunks, hunkIndex))
        throw new NormalizationError('invalid_changed_lines');
      const hunk = file.hunks[hunkIndex];
      if (
        !hunk ||
        typeof hunk.id !== 'string' ||
        !HUNK_ID_PATTERN.test(hunk.id) ||
        identities.has(hunk.id) ||
        !Number.isSafeInteger(hunk.start) ||
        !Number.isSafeInteger(hunk.end) ||
        hunk.start < 1 ||
        hunk.end < hunk.start
      )
        throw new NormalizationError('invalid_changed_lines');
      identities.add(hunk.id);
      hunks.push({ id: hunk.id, start: hunk.start, end: hunk.end });
    }
    hunks.sort((a, b) => a.start - b.start || a.end - b.end || compare(a.id, b.id));
    for (let i = 1; i < hunks.length; i++) {
      if (hunks[i]!.start <= hunks[i - 1]!.end)
        throw new NormalizationError('invalid_changed_lines');
    }
    mapperInput.push({ path: file.path, hunks });
  }

  // The mapper validates paths, file uniqueness, report bindings and coverage input once.
  const lineMap = buildTestpilotLineMap(
    binding,
    mapperInput.map(({ path, hunks }) => ({ path, lines: hunks })),
    reports,
  );

  let associations = 0;
  let changedLines = 0;
  let coveredLines = 0;
  let hunkCount = 0;
  let wholeHunkCount = 0;

  const sortedFiles = [...mapperInput].sort((a, b) => compare(a.path, b.path));
  const files: TestpilotWholeHunkFile[] = sortedFiles.map((file, fileIndex) => {
    const mapped = lineMap.files[fileIndex];
    if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');
    let rangeIndex = 0;
    const hunks: TestpilotWholeHunkEntry[] = file.hunks.map((hunk) => {
      const changed = hunk.end - hunk.start + 1;
      const perTestCovered = new Map<string, number>();
      let hunkCovered = 0;

      while (rangeIndex < mapped.covered.length && mapped.covered[rangeIndex]!.end < hunk.start) {
        rangeIndex++;
      }
      for (let i = rangeIndex; i < mapped.covered.length; i++) {
        const range = mapped.covered[i]!;
        if (range.start > hunk.end) break;
        const start = Math.max(hunk.start, range.start);
        const end = Math.min(hunk.end, range.end);
        const overlap = end - start + 1;
        hunkCovered += overlap;
        for (const testId of range.testIds) {
          perTestCovered.set(testId, (perTestCovered.get(testId) ?? 0) + overlap);
        }
      }

      const sortedIds = [...perTestCovered.keys()].sort(compare);
      associations += sortedIds.length;
      if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');

      const completeTestIds: string[] = [];
      const partialTestIds: string[] = [];
      const tests: TestpilotWholeHunkTestSupport[] = [];
      for (const testId of sortedIds) {
        const testCovered = perTestCovered.get(testId)!;
        const complete = testCovered === changed;
        if (complete) completeTestIds.push(testId);
        else partialTestIds.push(testId);
        tests.push({ testId, coveredLines: testCovered, complete });
      }

      hunkCount++;
      if (completeTestIds.length > 0) wholeHunkCount++;
      changedLines += changed;
      coveredLines += hunkCovered;

      return {
        id: hunk.id,
        start: hunk.start,
        end: hunk.end,
        changedLines: changed,
        coveredLines: hunkCovered,
        completeTestIds,
        partialTestIds,
        tests,
      };
    });
    return { path: file.path, hunks };
  });

  if (
    changedLines !== lineMap.summary.changedLines ||
    coveredLines !== lineMap.summary.coveredLines
  )
    throw new NormalizationError('invalid_changed_lines');

  return {
    binding: lineMap.binding,
    summary: { changedLines, coveredLines, hunkCount, wholeHunkCount },
    files,
  };
}
