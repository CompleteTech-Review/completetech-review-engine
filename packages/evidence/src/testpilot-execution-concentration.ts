import { type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  type JointCoverageTestRef,
  type TestpilotJointCoverageReport,
} from './testpilot-joint-coverage.js';
import { type LineMapBinding } from './testpilot-line-map.js';
import {
  TestpilotShardProvenanceMismatchError,
  type MissingTestShard,
} from './testpilot-report-shards.js';

export const EXECUTION_CONCENTRATION_MAX_FILES = 10_000;
export const EXECUTION_CONCENTRATION_MAX_RANGES = 100_000;

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u;
const HEAD_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface ExecutionConcentrationSingleRange extends LineRange {
  readonly executionId: string;
  readonly testIds: readonly string[];
}

export interface ExecutionConcentrationMultiRange extends LineRange {
  readonly executionIds: readonly string[];
  readonly testIds: readonly string[];
}

export interface ExecutionConcentrationNoHitRanges {
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
}

export interface ExecutionConcentrationFile {
  readonly path: string;
  readonly singleExecutionLines: number;
  readonly multiExecutionLines: number;
  readonly partialOnlyLines: number;
  readonly uncoveredLines: number;
  readonly notInstrumentedLines: number;
  readonly singleExecutionRanges: readonly ExecutionConcentrationSingleRange[];
  readonly multiExecutionRanges: readonly ExecutionConcentrationMultiRange[];
  readonly partialOnlyRanges: readonly LineRange[];
  readonly noReportedHit: ExecutionConcentrationNoHitRanges;
}

export interface ExecutionConcentrationSummary {
  readonly changedLines: number;
  readonly completeCoveredLines: number;
  readonly singleExecutionLines: number;
  readonly multiExecutionLines: number;
  readonly partialOnlyLines: number;
  readonly uncoveredLines: number;
  readonly notInstrumentedLines: number;
  readonly expectedShards: number;
  readonly receivedShards: number;
  readonly missingShards: number;
}

export interface TestpilotExecutionConcentrationReport {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly staticAttributionOnly: true;
  readonly executionClaimed: false;
  readonly complete: boolean;
  readonly missing: readonly MissingTestShard[];
  readonly summary: ExecutionConcentrationSummary;
  readonly files: readonly ExecutionConcentrationFile[];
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
  if (!source || typeof source !== 'object') throw new NormalizationError('invalid_input');
  const snapshot = { repository: source.repository, head: source.head };
  if (!validBinding(snapshot)) throw new NormalizationError('invalid_input');
  return Object.freeze(snapshot);
}

function assertNonEmptyString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new NormalizationError('invalid_input');
  }
  return value;
}

function rangeLength(start: number, end: number): number {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    throw new NormalizationError('invalid_input');
  }
  const len = end - start + 1;
  if (!Number.isSafeInteger(len) || len < 1) {
    throw new NormalizationError('invalid_input');
  }
  return len;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function recordTestExecution(
  executionByTestId: Map<string, string>,
  testId: string,
  executionId: string,
): void {
  const existing = executionByTestId.get(testId);
  if (existing !== undefined && existing !== executionId) {
    throw new TestpilotShardProvenanceMismatchError();
  }
  executionByTestId.set(testId, executionId);
}

function collectTestRefs(
  refs: readonly JointCoverageTestRef[],
  executionByTestId: Map<string, string>,
): { readonly executionIds: readonly string[]; readonly testIds: readonly string[] } {
  if (!Array.isArray(refs)) throw new NormalizationError('invalid_input');
  const executionSet = new Set<string>();
  const testSet = new Set<string>();
  for (let i = 0; i < refs.length; i++) {
    if (!Object.hasOwn(refs, i)) throw new NormalizationError('invalid_input');
    const ref = refs[i];
    if (!ref || typeof ref !== 'object') throw new NormalizationError('invalid_input');
    const testId = assertNonEmptyString(ref.testId);
    const executionId = assertNonEmptyString(ref.executionId);
    recordTestExecution(executionByTestId, testId, executionId);
    executionSet.add(executionId);
    testSet.add(testId);
  }
  return {
    executionIds: Object.freeze([...executionSet].sort(compare)),
    testIds: Object.freeze([...testSet].sort(compare)),
  };
}

function mergePlainRanges(
  rawRanges: readonly LineRange[],
  countRange: () => void,
): { readonly ranges: readonly LineRange[]; readonly lineCount: number } {
  if (!Array.isArray(rawRanges)) throw new NormalizationError('invalid_input');
  const normalized: { start: number; end: number }[] = [];
  for (let i = 0; i < rawRanges.length; i++) {
    if (!Object.hasOwn(rawRanges, i)) throw new NormalizationError('invalid_input');
    countRange();
    const r = rawRanges[i];
    if (!r || typeof r !== 'object') throw new NormalizationError('invalid_input');
    rangeLength(r.start, r.end);
    normalized.push({ start: r.start, end: r.end });
  }
  normalized.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: { start: number; end: number }[] = [];
  let lineCount = 0;
  for (const r of normalized) {
    const last = merged.at(-1);
    if (last && r.start <= last.end) {
      throw new NormalizationError('invalid_input');
    }
    lineCount += rangeLength(r.start, r.end);
    if (last && r.start === last.end + 1) {
      last.end = r.end;
    } else {
      merged.push({ start: r.start, end: r.end });
    }
  }
  return {
    ranges: Object.freeze(merged.map((r) => Object.freeze({ start: r.start, end: r.end }))),
    lineCount,
  };
}

function validateSummaryCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new NormalizationError('invalid_input');
  }
  return value;
}

/**
 * Projects a `TestpilotJointCoverageReport` into compact adjacent ranges showing
 * which complete changed-line coverage depends on a single execution ID, even
 * when multiple test IDs cover the same line.
 *
 * Counts distinct execution identities per complete range using range arithmetic
 * only (never expanding lines). Preserves partial hits, uncovered lines,
 * uninstrumented lines, and incomplete inventory status separately.
 *
 * Output is static attribution only (`evidenceLevel: 'model_inferred'`,
 * `staticAttributionOnly: true`, `executionClaimed: false`) and makes no
 * change to check verdicts.
 */
export function projectTestpilotExecutionConcentration(
  report: TestpilotJointCoverageReport,
): TestpilotExecutionConcentrationReport {
  if (!report || typeof report !== 'object') throw new NormalizationError('invalid_input');
  const binding = snapshotBinding(report.binding);
  if (typeof report.complete !== 'boolean') throw new NormalizationError('invalid_input');
  if (!Array.isArray(report.missing)) throw new NormalizationError('invalid_input');
  if (!Array.isArray(report.tests)) throw new NormalizationError('invalid_input');
  if (!Array.isArray(report.files)) throw new NormalizationError('invalid_input');
  if (!report.summary || typeof report.summary !== 'object') {
    throw new NormalizationError('invalid_input');
  }
  if (report.files.length > EXECUTION_CONCENTRATION_MAX_FILES) {
    throw new NormalizationError('size_limit');
  }

  const executionByTestId = new Map<string, string>();
  for (let i = 0; i < report.tests.length; i++) {
    if (!Object.hasOwn(report.tests, i)) throw new NormalizationError('invalid_input');
    const status = report.tests[i];
    if (!status || typeof status !== 'object') throw new NormalizationError('invalid_input');
    recordTestExecution(
      executionByTestId,
      assertNonEmptyString(status.testId),
      assertNonEmptyString(status.executionId),
    );
  }

  const missing: MissingTestShard[] = [];
  for (let i = 0; i < report.missing.length; i++) {
    if (!Object.hasOwn(report.missing, i)) throw new NormalizationError('invalid_input');
    const entry = report.missing[i];
    if (!entry || typeof entry !== 'object') throw new NormalizationError('invalid_input');
    const testId = assertNonEmptyString(entry.testId);
    const executionId = assertNonEmptyString(entry.executionId);
    const shardId = assertNonEmptyString(entry.shardId);
    recordTestExecution(executionByTestId, testId, executionId);
    missing.push(Object.freeze({ testId, executionId, shardId }));
  }

  const expectedShards = validateSummaryCount(report.summary.expectedShards);
  const receivedShards = validateSummaryCount(report.summary.receivedShards);
  const missingShards = validateSummaryCount(report.summary.missingShards);

  let seenRanges = 0;
  function countRange(): void {
    seenRanges++;
    if (seenRanges > EXECUTION_CONCENTRATION_MAX_RANGES) {
      throw new NormalizationError('size_limit');
    }
  }

  let totalSingleLines = 0;
  let totalMultiLines = 0;
  let totalPartialLines = 0;
  let totalUncoveredLines = 0;
  let totalNotInstrumentedLines = 0;

  const sortedFiles = [...report.files].sort((a, b) => compare(a.path, b.path));
  const files: ExecutionConcentrationFile[] = sortedFiles.map((file) => {
    if (!file || typeof file !== 'object') throw new NormalizationError('invalid_input');
    const path = assertNonEmptyString(file.path);

    if (!Array.isArray(file.tests)) throw new NormalizationError('invalid_input');
    for (let i = 0; i < file.tests.length; i++) {
      if (!Object.hasOwn(file.tests, i)) throw new NormalizationError('invalid_input');
      const status = file.tests[i];
      if (!status || typeof status !== 'object') throw new NormalizationError('invalid_input');
      recordTestExecution(
        executionByTestId,
        assertNonEmptyString(status.testId),
        assertNonEmptyString(status.executionId),
      );
    }

    if (!Array.isArray(file.completeCovered)) throw new NormalizationError('invalid_input');
    const completeEntries: {
      start: number;
      end: number;
      executionIds: readonly string[];
      testIds: readonly string[];
    }[] = [];

    for (let i = 0; i < file.completeCovered.length; i++) {
      if (!Object.hasOwn(file.completeCovered, i)) throw new NormalizationError('invalid_input');
      countRange();
      const entry = file.completeCovered[i];
      if (!entry || typeof entry !== 'object') throw new NormalizationError('invalid_input');
      rangeLength(entry.start, entry.end);
      const completeRefs = collectTestRefs(entry.tests, executionByTestId);
      collectTestRefs(entry.partialTests, executionByTestId);
      if (completeRefs.executionIds.length === 0) {
        throw new NormalizationError('invalid_input');
      }
      completeEntries.push({
        start: entry.start,
        end: entry.end,
        executionIds: completeRefs.executionIds,
        testIds: completeRefs.testIds,
      });
    }
    completeEntries.sort((a, b) => a.start - b.start || a.end - b.end);

    const singleRanges: {
      start: number;
      end: number;
      executionId: string;
      testIds: readonly string[];
    }[] = [];
    const multiRanges: {
      start: number;
      end: number;
      executionIds: readonly string[];
      testIds: readonly string[];
    }[] = [];

    let singleExecutionLines = 0;
    let multiExecutionLines = 0;
    let prevCompleteEnd = 0;

    for (const entry of completeEntries) {
      if (entry.start <= prevCompleteEnd) {
        throw new NormalizationError('invalid_input');
      }
      prevCompleteEnd = entry.end;
      const len = rangeLength(entry.start, entry.end);

      if (entry.executionIds.length === 1) {
        const executionId = entry.executionIds[0]!;
        singleExecutionLines += len;
        const last = singleRanges.at(-1);
        if (
          last &&
          entry.start === last.end + 1 &&
          last.executionId === executionId &&
          sameStringList(last.testIds, entry.testIds)
        ) {
          last.end = entry.end;
        } else {
          singleRanges.push({
            start: entry.start,
            end: entry.end,
            executionId,
            testIds: entry.testIds,
          });
        }
      } else {
        multiExecutionLines += len;
        const last = multiRanges.at(-1);
        if (
          last &&
          entry.start === last.end + 1 &&
          sameStringList(last.executionIds, entry.executionIds) &&
          sameStringList(last.testIds, entry.testIds)
        ) {
          last.end = entry.end;
        } else {
          multiRanges.push({
            start: entry.start,
            end: entry.end,
            executionIds: entry.executionIds,
            testIds: entry.testIds,
          });
        }
      }
    }

    if (!Array.isArray(file.partialOnly)) throw new NormalizationError('invalid_input');
    for (let i = 0; i < file.partialOnly.length; i++) {
      if (!Object.hasOwn(file.partialOnly, i)) throw new NormalizationError('invalid_input');
      const entry = file.partialOnly[i];
      if (!entry || typeof entry !== 'object') throw new NormalizationError('invalid_input');
      collectTestRefs(entry.tests, executionByTestId);
    }
    const partial = mergePlainRanges(file.partialOnly, countRange);

    if (!file.noReportedHit || typeof file.noReportedHit !== 'object') {
      throw new NormalizationError('invalid_input');
    }
    const uncovered = mergePlainRanges(file.noReportedHit.uncovered, countRange);
    const notInstrumented = mergePlainRanges(file.noReportedHit.notInstrumented, countRange);

    totalSingleLines += singleExecutionLines;
    totalMultiLines += multiExecutionLines;
    totalPartialLines += partial.lineCount;
    totalUncoveredLines += uncovered.lineCount;
    totalNotInstrumentedLines += notInstrumented.lineCount;

    return Object.freeze({
      path,
      singleExecutionLines,
      multiExecutionLines,
      partialOnlyLines: partial.lineCount,
      uncoveredLines: uncovered.lineCount,
      notInstrumentedLines: notInstrumented.lineCount,
      singleExecutionRanges: Object.freeze(singleRanges.map((r) => Object.freeze(r))),
      multiExecutionRanges: Object.freeze(multiRanges.map((r) => Object.freeze(r))),
      partialOnlyRanges: partial.ranges,
      noReportedHit: Object.freeze({
        uncovered: uncovered.ranges,
        notInstrumented: notInstrumented.ranges,
      }),
    });
  });

  const completeCoveredLines = totalSingleLines + totalMultiLines;
  const changedLines =
    completeCoveredLines + totalPartialLines + totalUncoveredLines + totalNotInstrumentedLines;

  return Object.freeze({
    binding,
    evidenceLevel: 'model_inferred',
    staticAttributionOnly: true,
    executionClaimed: false,
    complete: report.complete,
    missing: Object.freeze(missing),
    summary: Object.freeze({
      changedLines,
      completeCoveredLines,
      singleExecutionLines: totalSingleLines,
      multiExecutionLines: totalMultiLines,
      partialOnlyLines: totalPartialLines,
      uncoveredLines: totalUncoveredLines,
      notInstrumentedLines: totalNotInstrumentedLines,
      expectedShards,
      receivedShards,
      missingShards,
    }),
    files: Object.freeze(files),
  });
}
