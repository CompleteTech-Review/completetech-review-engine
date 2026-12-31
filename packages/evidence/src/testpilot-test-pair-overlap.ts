import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  TestpilotBindingMismatchError,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';
import { buildTestpilotTestFootprint, type TestFootprintFile } from './testpilot-test-footprint.js';

export const TEST_PAIR_OVERLAP_MAX_REPORTS = 64;
export const TEST_PAIR_OVERLAP_MAX_RANGES = 100_000;

const TEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u;
const HEAD_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface TestPairOverlapInput {
  readonly binding: LineMapBinding;
  readonly changedFiles: readonly ChangedFile[];
  readonly reports: readonly TestCoverageReport[];
  readonly firstTestId: string;
  readonly secondTestId: string;
}

export interface TestPairFileOverlap {
  readonly path: string;
  readonly changedLineCount: number;
  readonly firstReported: boolean;
  readonly secondReported: boolean;
  readonly sharedCovered: readonly LineRange[];
  readonly firstHitSecondMissed: readonly LineRange[];
  readonly secondHitFirstMissed: readonly LineRange[];
  readonly firstHitSecondNotInstrumented: readonly LineRange[];
  readonly secondHitFirstNotInstrumented: readonly LineRange[];
  readonly firstHitSecondAbsent: readonly LineRange[];
  readonly secondHitFirstAbsent: readonly LineRange[];
  readonly bothMissed: readonly LineRange[];
  readonly noHitUninstrumented: readonly LineRange[];
  readonly noHitAbsent: readonly LineRange[];
}

export interface TestPairOverlapSummary {
  readonly changedFiles: number;
  readonly changedLines: number;
  readonly sharedCoveredLines: number;
  readonly firstHitSecondMissedLines: number;
  readonly secondHitFirstMissedLines: number;
  readonly firstHitSecondNotInstrumentedLines: number;
  readonly secondHitFirstNotInstrumentedLines: number;
  readonly firstHitSecondAbsentLines: number;
  readonly secondHitFirstAbsentLines: number;
  readonly bothMissedLines: number;
  readonly noHitUninstrumentedLines: number;
  readonly noHitAbsentLines: number;
}

export interface TestPairOverlapProjection {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly executionClaimed: false;
  readonly omissionRecommended: false;
  readonly firstTestId: string;
  readonly secondTestId: string;
  readonly summary: TestPairOverlapSummary;
  readonly files: readonly TestPairFileOverlap[];
}

/** Selected test IDs are identical or absent from the admitted reports. */
export class TestpilotPairSelectionError extends NormalizationError {
  readonly detail: 'identical' | 'unknown';

  constructor(detail: 'identical' | 'unknown') {
    super('invalid_input');
    this.name = 'TestpilotPairSelectionError';
    this.detail = detail;
  }
}

function validBinding(binding: LineMapBinding): boolean {
  return (
    !!binding &&
    typeof binding.repository === 'string' &&
    REPOSITORY_PATTERN.test(binding.repository) &&
    typeof binding.head === 'string' &&
    HEAD_PATTERN.test(binding.head)
  );
}

function snapshotBinding(source: LineMapBinding): LineMapBinding {
  const snapshot = { repository: source?.repository, head: source?.head };
  if (!validBinding(snapshot)) throw new NormalizationError('invalid_input');
  return Object.freeze(snapshot);
}

function freezeRange(start: number, end: number): LineRange {
  return Object.freeze({ start, end });
}

function freezeRanges(ranges: readonly LineRange[]): readonly LineRange[] {
  if (ranges.length === 0) return Object.freeze([]);
  return Object.freeze(ranges.map((range) => freezeRange(range.start, range.end)));
}

function mergeRange(target: LineRange[], start: number, end: number): void {
  const last = target.at(-1);
  if (last && start <= last.end + 1) {
    target[target.length - 1] = {
      start: last.start,
      end: end > last.end ? end : last.end,
    };
  } else {
    target.push({ start, end });
  }
}

/** Two-pointer intersection of sorted, disjoint inclusive line ranges without enumerating lines. */
function intersectRanges(
  left: readonly LineRange[],
  right: readonly LineRange[],
): readonly LineRange[] {
  if (left.length === 0 || right.length === 0) return Object.freeze([]);
  const result: LineRange[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i]!;
    const b = right[j]!;
    const start = a.start > b.start ? a.start : b.start;
    const end = a.end < b.end ? a.end : b.end;
    if (start <= end) mergeRange(result, start, end);
    if (a.end < b.end) i++;
    else if (b.end < a.end) j++;
    else {
      i++;
      j++;
    }
  }
  return freezeRanges(result);
}

/** Two-pointer union of sorted inclusive line ranges, coalescing overlapping or adjacent spans. */
function unionSortedRanges(
  left: readonly LineRange[],
  right: readonly LineRange[],
): readonly LineRange[] {
  if (left.length === 0) return freezeRanges(right);
  if (right.length === 0) return freezeRanges(left);
  const result: LineRange[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    let next: LineRange;
    if (i >= left.length) next = right[j++]!;
    else if (j >= right.length) next = left[i++]!;
    else {
      const a = left[i]!;
      const b = right[j]!;
      next =
        a.start < b.start || (a.start === b.start && a.end <= b.end) ? left[i++]! : right[j++]!;
    }
    mergeRange(result, next.start, next.end);
  }
  return freezeRanges(result);
}

/** Subtracts sorted disjoint ranges from sorted disjoint ranges without enumerating lines. */
function subtractRanges(
  source: readonly LineRange[],
  exclude: readonly LineRange[],
): readonly LineRange[] {
  if (source.length === 0 || exclude.length === 0) return freezeRanges(source);
  const result: LineRange[] = [];
  let exIndex = 0;
  for (const range of source) {
    let cursor = range.start;
    while (exIndex < exclude.length && exclude[exIndex]!.end < cursor) exIndex++;
    while (exIndex < exclude.length && exclude[exIndex]!.start <= range.end) {
      const cut = exclude[exIndex]!;
      if (cut.start > cursor) mergeRange(result, cursor, cut.start - 1);
      if (cut.end >= range.end) {
        cursor = range.end + 1;
        break;
      }
      cursor = cut.end + 1;
      exIndex++;
    }
    if (cursor <= range.end) mergeRange(result, cursor, range.end);
  }
  return freezeRanges(result);
}

function countLines(ranges: readonly LineRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start + 1;
  return total;
}

/**
 * Compares two explicitly selected tests across the same changed lines by intersecting
 * sorted ranges per path from `buildTestpilotTestFootprint`, without enumerating lines.
 *
 * Shared hits, explicit zero-hit misses, uninstrumented regions and absent file reports
 * remain strictly separated so a missing file or uninstrumented line never implies an
 * explicit miss or unique coverage. Output preserves `model_inferred`, makes no claim of
 * test execution, and never recommends omitting tests.
 */
export function compareTestpilotTestPairOverlap(
  input: TestPairOverlapInput,
): TestPairOverlapProjection {
  if (!input || typeof input !== 'object') throw new NormalizationError('invalid_input');
  const binding = snapshotBinding(input.binding);
  const firstTestId = input.firstTestId;
  const secondTestId = input.secondTestId;
  if (
    typeof firstTestId !== 'string' ||
    !TEST_ID_PATTERN.test(firstTestId) ||
    typeof secondTestId !== 'string' ||
    !TEST_ID_PATTERN.test(secondTestId)
  )
    throw new NormalizationError('invalid_input');
  if (firstTestId === secondTestId) throw new TestpilotPairSelectionError('identical');

  const rawReports = input.reports;
  if (!Array.isArray(rawReports)) throw new NormalizationError('invalid_input');
  const reportCount = rawReports.length;
  if (!Number.isSafeInteger(reportCount) || reportCount < 0)
    throw new NormalizationError('invalid_input');
  if (reportCount > TEST_PAIR_OVERLAP_MAX_REPORTS) throw new NormalizationError('size_limit');

  const capturedReports: TestCoverageReport[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < reportCount; i++) {
    if (!Object.hasOwn(rawReports, i)) throw new NormalizationError('invalid_input');
    const entry = rawReports[i];
    if (!entry) throw new NormalizationError('invalid_input');
    const reportBinding = snapshotBinding(entry.binding);
    if (reportBinding.repository !== binding.repository || reportBinding.head !== binding.head)
      throw new TestpilotBindingMismatchError();
    const testId = entry.testId;
    if (typeof testId !== 'string' || !TEST_ID_PATTERN.test(testId) || seenIds.has(testId))
      throw new NormalizationError('invalid_input');
    seenIds.add(testId);
    capturedReports.push({
      binding: reportBinding,
      testId,
      attribution: entry.attribution,
      format: entry.format,
      provenance: entry.provenance,
      bytes: entry.bytes,
      ...(entry.repositoryRoot === undefined ? {} : { repositoryRoot: entry.repositoryRoot }),
    });
  }

  if (!seenIds.has(firstTestId) || !seenIds.has(secondTestId))
    throw new TestpilotPairSelectionError('unknown');

  const changedIndex = indexChangedLines(input.changedFiles);
  const stableChangedFiles: ChangedFile[] = [...changedIndex]
    .sort(([a], [b]) => compare(a, b))
    .map(([path, lines]) => ({ path, lines }));

  const footprint = buildTestpilotTestFootprint(binding, stableChangedFiles, capturedReports);
  const footprintByTest = new Map(footprint.tests.map((test) => [test.testId, test]));
  const firstFootprint = footprintByTest.get(firstTestId);
  const secondFootprint = footprintByTest.get(secondTestId);
  if (stableChangedFiles.length > 0 && (!firstFootprint || !secondFootprint))
    throw new TestpilotPairSelectionError('unknown');

  const firstFiles = new Map<string, TestFootprintFile>(
    (firstFootprint?.files ?? []).map((file) => [file.path, file]),
  );
  const secondFiles = new Map<string, TestFootprintFile>(
    (secondFootprint?.files ?? []).map((file) => [file.path, file]),
  );

  let emittedRanges = 0;
  function countRanges(count: number): void {
    emittedRanges += count;
    if (emittedRanges > TEST_PAIR_OVERLAP_MAX_RANGES) throw new NormalizationError('size_limit');
  }

  let sharedCoveredLines = 0;
  let firstHitSecondMissedLines = 0;
  let secondHitFirstMissedLines = 0;
  let firstHitSecondNotInstrumentedLines = 0;
  let secondHitFirstNotInstrumentedLines = 0;
  let firstHitSecondAbsentLines = 0;
  let secondHitFirstAbsentLines = 0;
  let bothMissedLines = 0;
  let noHitUninstrumentedLines = 0;
  let noHitAbsentLines = 0;

  const files: TestPairFileOverlap[] = stableChangedFiles.map(({ path, lines }) => {
    const firstFile = firstFiles.get(path);
    const secondFile = secondFiles.get(path);
    const firstReported = firstFile?.reported ?? false;
    const secondReported = secondFile?.reported ?? false;
    const firstCovered = firstReported ? (firstFile?.covered ?? []) : [];
    const secondCovered = secondReported ? (secondFile?.covered ?? []) : [];
    const firstUncovered = firstReported ? (firstFile?.uncovered ?? []) : [];
    const secondUncovered = secondReported ? (secondFile?.uncovered ?? []) : [];
    const firstNotInstrumented = firstReported ? (firstFile?.notInstrumented ?? []) : [];
    const secondNotInstrumented = secondReported ? (secondFile?.notInstrumented ?? []) : [];

    const sharedCovered = intersectRanges(firstCovered, secondCovered);
    const firstHitSecondMissed = secondReported
      ? intersectRanges(firstCovered, secondUncovered)
      : Object.freeze([]);
    const secondHitFirstMissed = firstReported
      ? intersectRanges(secondCovered, firstUncovered)
      : Object.freeze([]);
    const firstHitSecondNotInstrumented = secondReported
      ? intersectRanges(firstCovered, secondNotInstrumented)
      : Object.freeze([]);
    const secondHitFirstNotInstrumented = firstReported
      ? intersectRanges(secondCovered, firstNotInstrumented)
      : Object.freeze([]);
    const firstHitSecondAbsent = secondReported ? Object.freeze([]) : freezeRanges(firstCovered);
    const secondHitFirstAbsent = firstReported ? Object.freeze([]) : freezeRanges(secondCovered);
    const bothMissed =
      firstReported && secondReported
        ? intersectRanges(firstUncovered, secondUncovered)
        : Object.freeze([]);

    const anyHit = unionSortedRanges(firstCovered, secondCovered);
    const noHit = subtractRanges(lines, anyHit);
    const noHitUninstrumented =
      firstReported && secondReported ? subtractRanges(noHit, bothMissed) : Object.freeze([]);
    const noHitAbsent = firstReported && secondReported ? Object.freeze([]) : noHit;

    countRanges(
      sharedCovered.length +
        firstHitSecondMissed.length +
        secondHitFirstMissed.length +
        firstHitSecondNotInstrumented.length +
        secondHitFirstNotInstrumented.length +
        firstHitSecondAbsent.length +
        secondHitFirstAbsent.length +
        bothMissed.length +
        noHitUninstrumented.length +
        noHitAbsent.length,
    );

    sharedCoveredLines += countLines(sharedCovered);
    firstHitSecondMissedLines += countLines(firstHitSecondMissed);
    secondHitFirstMissedLines += countLines(secondHitFirstMissed);
    firstHitSecondNotInstrumentedLines += countLines(firstHitSecondNotInstrumented);
    secondHitFirstNotInstrumentedLines += countLines(secondHitFirstNotInstrumented);
    firstHitSecondAbsentLines += countLines(firstHitSecondAbsent);
    secondHitFirstAbsentLines += countLines(secondHitFirstAbsent);
    bothMissedLines += countLines(bothMissed);
    noHitUninstrumentedLines += countLines(noHitUninstrumented);
    noHitAbsentLines += countLines(noHitAbsent);

    return Object.freeze({
      path,
      changedLineCount: countLines(lines),
      firstReported,
      secondReported,
      sharedCovered,
      firstHitSecondMissed,
      secondHitFirstMissed,
      firstHitSecondNotInstrumented,
      secondHitFirstNotInstrumented,
      firstHitSecondAbsent,
      secondHitFirstAbsent,
      bothMissed,
      noHitUninstrumented,
      noHitAbsent,
    });
  });

  return Object.freeze({
    binding,
    evidenceLevel: 'model_inferred',
    executionClaimed: false,
    omissionRecommended: false,
    firstTestId,
    secondTestId,
    summary: Object.freeze({
      changedFiles: files.length,
      changedLines: footprint.summary.changedLines,
      sharedCoveredLines,
      firstHitSecondMissedLines,
      secondHitFirstMissedLines,
      firstHitSecondNotInstrumentedLines,
      secondHitFirstNotInstrumentedLines,
      firstHitSecondAbsentLines,
      secondHitFirstAbsentLines,
      bothMissedLines,
      noHitUninstrumentedLines,
      noHitAbsentLines,
    }),
    files: Object.freeze(files),
  });
}
