import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

export const UNIQUE_LINE_COVERAGE_MAX_TESTS = 64;
export const UNIQUE_LINE_COVERAGE_MAX_RANGES = 100_000;

const TEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u;
const HEAD_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Independently supplied inventory attesting every expected test for a repository and head. */
export interface UniqueLineInventory {
  readonly binding: LineMapBinding;
  readonly testIds: readonly string[];
  /** Must be explicitly true before exclusivity claims are permitted. */
  readonly complete: boolean;
}

export interface UniqueLineCoverageInput {
  readonly binding: LineMapBinding;
  readonly changedFiles: readonly ChangedFile[];
  readonly inventory: UniqueLineInventory;
  readonly reports: readonly TestCoverageReport[];
}

export interface ExclusiveCoveredRange extends LineRange {
  readonly testId: string;
}

export interface SharedCoveredRange extends LineRange {
  readonly testIds: readonly string[];
}

export type NoHitClassification =
  'no_reports' | 'explicit_zero_hits' | 'uninstrumented' | 'file_absent' | 'mixed';

export interface NoHitRange extends LineRange {
  readonly classification: NoHitClassification;
  readonly uncoveredBy: readonly string[];
  readonly notInstrumentedBy: readonly string[];
  readonly absentReportTestIds: readonly string[];
}

export interface UniqueLineFileProjection {
  readonly path: string;
  readonly changedLineCount: number;
  readonly exclusiveRanges: readonly ExclusiveCoveredRange[];
  readonly sharedRanges: readonly SharedCoveredRange[];
  readonly noHitRanges: readonly NoHitRange[];
}

export interface TestExclusiveFileRanges {
  readonly path: string;
  readonly ranges: readonly LineRange[];
  readonly lineCount: number;
}

export interface TestUniqueCoverageProjection {
  readonly testId: string;
  readonly exclusiveFiles: readonly TestExclusiveFileRanges[];
  readonly exclusiveLineCount: number;
  readonly sharedLineCount: number;
  readonly reportedFiles: number;
  readonly absentFiles: readonly string[];
}

export interface UniqueLineCoverageProjection {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly executionClaimed: false;
  readonly exclusivityClaimed: true;
  readonly inventoryTestIds: readonly string[];
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly exclusiveLines: number;
    readonly sharedLines: number;
    readonly noHitLines: number;
  };
  readonly files: readonly UniqueLineFileProjection[];
  readonly byTest: readonly TestUniqueCoverageProjection[];
}

/** Inventory is incomplete or does not exactly match the supplied per-test reports. */
export class TestpilotIncompleteInventoryError extends NormalizationError {
  readonly detail: 'incomplete' | 'mismatch';

  constructor(detail: 'incomplete' | 'mismatch') {
    super('invalid_input');
    this.name = 'TestpilotIncompleteInventoryError';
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

function snapshotInventory(
  source: UniqueLineInventory,
  expectedBinding: LineMapBinding,
): readonly string[] {
  if (!source || typeof source !== 'object') throw new NormalizationError('invalid_input');
  const inventoryBinding = snapshotBinding(source.binding);
  if (
    inventoryBinding.repository !== expectedBinding.repository ||
    inventoryBinding.head !== expectedBinding.head
  )
    throw new TestpilotBindingMismatchError();
  if (source.complete !== true) throw new TestpilotIncompleteInventoryError('incomplete');
  const rawTestIds = source.testIds;
  if (!Array.isArray(rawTestIds)) throw new NormalizationError('invalid_input');
  const count = rawTestIds.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > UNIQUE_LINE_COVERAGE_MAX_TESTS) throw new NormalizationError('size_limit');
  const seen = new Set<string>();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(rawTestIds, i)) throw new NormalizationError('invalid_input');
    const id = rawTestIds[i];
    if (typeof id !== 'string' || !TEST_ID_PATTERN.test(id) || seen.has(id))
      throw new NormalizationError('invalid_input');
    seen.add(id);
    ids.push(id);
  }
  return Object.freeze(ids.sort(compare));
}

function classifyNoHit(
  reportCount: number,
  uncoveredBy: readonly string[],
  notInstrumentedBy: readonly string[],
  absentReportTestIds: readonly string[],
): NoHitClassification {
  if (reportCount === 0) return 'no_reports';
  if (absentReportTestIds.length === reportCount) return 'file_absent';
  if (uncoveredBy.length > 0 && notInstrumentedBy.length === 0 && absentReportTestIds.length === 0)
    return 'explicit_zero_hits';
  if (notInstrumentedBy.length > 0 && uncoveredBy.length === 0 && absentReportTestIds.length === 0)
    return 'uninstrumented';
  return 'mixed';
}

function countLines(ranges: readonly LineRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start + 1;
  return total;
}

function mergeAdjacentRanges(ranges: readonly LineRange[]): readonly LineRange[] {
  if (ranges.length <= 1) return Object.freeze(ranges.map((r) => Object.freeze({ ...r })));
  const merged: LineRange[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + 1)
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else merged.push({ start: range.start, end: range.end });
  }
  return Object.freeze(merged.map((r) => Object.freeze(r)));
}

/**
 * Projects a bounded per-test view of changed lines that would lose all observed
 * coverage if one particular test disappeared. Requires a complete, binding-matched,
 * independently supplied test inventory that exactly matches the supplied reports.
 *
 * Output preserves `model_inferred` and makes no claim of test execution.
 */
export function buildTestpilotUniqueLineCoverage(
  input: UniqueLineCoverageInput,
): UniqueLineCoverageProjection {
  if (!input || typeof input !== 'object') throw new NormalizationError('invalid_input');
  const binding = snapshotBinding(input.binding);
  const inventoryTestIds = snapshotInventory(input.inventory, binding);
  const rawReports = input.reports;
  if (!Array.isArray(rawReports)) throw new NormalizationError('invalid_input');
  const reportCount = rawReports.length;
  if (!Number.isSafeInteger(reportCount) || reportCount < 0)
    throw new NormalizationError('invalid_input');
  if (reportCount > UNIQUE_LINE_COVERAGE_MAX_TESTS) throw new NormalizationError('size_limit');

  const inventorySet = new Set(inventoryTestIds);
  const capturedReports: TestCoverageReport[] = [];
  const seenReportIds = new Set<string>();
  for (let i = 0; i < reportCount; i++) {
    if (!Object.hasOwn(rawReports, i)) throw new NormalizationError('invalid_input');
    const entry = rawReports[i];
    if (!entry) throw new NormalizationError('invalid_input');
    const reportBinding = snapshotBinding(entry.binding);
    if (reportBinding.repository !== binding.repository || reportBinding.head !== binding.head)
      throw new TestpilotBindingMismatchError();
    const testId = entry.testId;
    if (typeof testId !== 'string' || !TEST_ID_PATTERN.test(testId) || seenReportIds.has(testId))
      throw new NormalizationError('invalid_input');
    seenReportIds.add(testId);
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

  if (seenReportIds.size !== inventorySet.size)
    throw new TestpilotIncompleteInventoryError('mismatch');
  for (const id of inventorySet) {
    if (!seenReportIds.has(id)) throw new TestpilotIncompleteInventoryError('mismatch');
  }

  const changedIndex = indexChangedLines(input.changedFiles);
  const stableChangedFiles: ChangedFile[] = [...changedIndex]
    .sort(([a], [b]) => compare(a, b))
    .map(([path, lines]) => ({ path, lines }));

  const lineMap = buildTestpilotLineMap(binding, stableChangedFiles, capturedReports);

  let emittedRanges = 0;
  function countRange(delta = 1): void {
    emittedRanges += delta;
    if (emittedRanges > UNIQUE_LINE_COVERAGE_MAX_RANGES) throw new NormalizationError('size_limit');
  }

  let exclusiveLinesTotal = 0;
  let sharedLinesTotal = 0;
  let noHitLinesTotal = 0;

  const perTestExclusive = new Map<string, Map<string, LineRange[]>>();
  const perTestSharedCount = new Map<string, number>();
  const perTestReportedFiles = new Map<string, number>();
  const perTestAbsentFiles = new Map<string, string[]>();
  for (const testId of inventoryTestIds) {
    perTestExclusive.set(testId, new Map());
    perTestSharedCount.set(testId, 0);
    perTestReportedFiles.set(testId, 0);
    perTestAbsentFiles.set(testId, []);
  }

  const files: UniqueLineFileProjection[] = lineMap.files.map((mappedFile) => {
    const changedRanges = changedIndex.get(mappedFile.path)!;
    const changedLineCount = countLines(changedRanges);

    const exclusiveRanges: ExclusiveCoveredRange[] = [];
    const sharedRanges: SharedCoveredRange[] = [];

    for (const covered of mappedFile.covered) {
      countRange();
      const length = covered.end - covered.start + 1;
      if (covered.testIds.length === 1) {
        const testId = covered.testIds[0]!;
        exclusiveRanges.push(Object.freeze({ start: covered.start, end: covered.end, testId }));
        exclusiveLinesTotal += length;
        const fileMap = perTestExclusive.get(testId)!;
        let list = fileMap.get(mappedFile.path);
        if (!list) {
          list = [];
          fileMap.set(mappedFile.path, list);
        }
        list.push({ start: covered.start, end: covered.end });
      } else {
        const testIds = Object.freeze([...covered.testIds]);
        sharedRanges.push(Object.freeze({ start: covered.start, end: covered.end, testIds }));
        sharedLinesTotal += length;
        for (const testId of testIds) {
          perTestSharedCount.set(testId, (perTestSharedCount.get(testId) ?? 0) + length);
        }
      }
    }

    const absentReportTestIds: string[] = [];
    interface Event {
      readonly at: number;
      readonly kind: 'changed' | 'covered' | 'uncovered' | 'not_instrumented';
      readonly testId?: string;
      readonly delta: 1 | -1;
    }
    const events: Event[] = [];
    for (const range of changedRanges) {
      events.push({ at: range.start, kind: 'changed', delta: 1 });
      events.push({ at: range.end + 1, kind: 'changed', delta: -1 });
    }
    for (const covered of mappedFile.covered) {
      events.push({ at: covered.start, kind: 'covered', delta: 1 });
      events.push({ at: covered.end + 1, kind: 'covered', delta: -1 });
    }
    for (const report of mappedFile.reports) {
      if (!report.reported) {
        absentReportTestIds.push(report.testId);
        perTestAbsentFiles.get(report.testId)!.push(mappedFile.path);
      } else {
        perTestReportedFiles.set(report.testId, (perTestReportedFiles.get(report.testId) ?? 0) + 1);
        for (const range of report.uncovered) {
          events.push({ at: range.start, kind: 'uncovered', testId: report.testId, delta: 1 });
          events.push({ at: range.end + 1, kind: 'uncovered', testId: report.testId, delta: -1 });
        }
        for (const range of report.notInstrumented) {
          events.push({
            at: range.start,
            kind: 'not_instrumented',
            testId: report.testId,
            delta: 1,
          });
          events.push({
            at: range.end + 1,
            kind: 'not_instrumented',
            testId: report.testId,
            delta: -1,
          });
        }
      }
    }
    absentReportTestIds.sort(compare);
    const frozenAbsent = Object.freeze(absentReportTestIds);

    events.sort((a, b) => a.at - b.at);
    let inChanged = 0;
    let inCovered = 0;
    const activeUncovered = new Set<string>();
    const activeNotInstrumented = new Set<string>();
    const noHitRanges: NoHitRange[] = [];

    let previous = 0;
    let i = 0;
    while (i < events.length) {
      const at = events[i]!.at;
      if (inChanged > 0 && inCovered === 0 && at > previous) {
        const uncoveredBy = Object.freeze([...activeUncovered].sort(compare));
        const notInstrumentedBy = Object.freeze([...activeNotInstrumented].sort(compare));
        const classification = classifyNoHit(
          inventoryTestIds.length,
          uncoveredBy,
          notInstrumentedBy,
          frozenAbsent,
        );
        countRange();
        noHitRanges.push(
          Object.freeze({
            start: previous,
            end: at - 1,
            classification,
            uncoveredBy,
            notInstrumentedBy,
            absentReportTestIds: frozenAbsent,
          }),
        );
        noHitLinesTotal += at - previous;
      }
      while (i < events.length && events[i]!.at === at) {
        const event = events[i++]!;
        if (event.kind === 'changed') inChanged += event.delta;
        else if (event.kind === 'covered') inCovered += event.delta;
        else if (event.kind === 'uncovered') {
          if (event.delta === 1) activeUncovered.add(event.testId!);
          else activeUncovered.delete(event.testId!);
        } else {
          if (event.delta === 1) activeNotInstrumented.add(event.testId!);
          else activeNotInstrumented.delete(event.testId!);
        }
      }
      previous = at;
    }

    return Object.freeze({
      path: mappedFile.path,
      changedLineCount,
      exclusiveRanges: Object.freeze(exclusiveRanges),
      sharedRanges: Object.freeze(sharedRanges),
      noHitRanges: Object.freeze(noHitRanges),
    });
  });

  const byTest: TestUniqueCoverageProjection[] = inventoryTestIds.map((testId) => {
    const fileMap = perTestExclusive.get(testId)!;
    const exclusiveFiles: TestExclusiveFileRanges[] = [...fileMap.entries()]
      .sort(([a], [b]) => compare(a, b))
      .map(([path, rawRanges]) => {
        const ranges = mergeAdjacentRanges(rawRanges);
        return Object.freeze({ path, ranges, lineCount: countLines(ranges) });
      });
    const exclusiveLineCount = exclusiveFiles.reduce((sum, entry) => sum + entry.lineCount, 0);
    return Object.freeze({
      testId,
      exclusiveFiles: Object.freeze(exclusiveFiles),
      exclusiveLineCount,
      sharedLineCount: perTestSharedCount.get(testId) ?? 0,
      reportedFiles: perTestReportedFiles.get(testId) ?? 0,
      absentFiles: Object.freeze([...perTestAbsentFiles.get(testId)!].sort(compare)),
    });
  });

  return Object.freeze({
    binding,
    evidenceLevel: 'model_inferred',
    executionClaimed: false,
    exclusivityClaimed: true,
    inventoryTestIds,
    summary: Object.freeze({
      changedLines: lineMap.summary.changedLines,
      coveredLines: lineMap.summary.coveredLines,
      exclusiveLines: exclusiveLinesTotal,
      sharedLines: sharedLinesTotal,
      noHitLines: noHitLinesTotal,
    }),
    files: Object.freeze(files),
    byTest: Object.freeze(byTest),
  });
}
