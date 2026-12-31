import type { ChangedFile, LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

/** Matches the association limit enforced by `buildTestpilotLineMap`. */
const TEST_FOOTPRINT_MAX_ASSOCIATIONS = 100_000;

export interface TestFootprintFile {
  readonly path: string;
  readonly reported: boolean;
  readonly covered: readonly LineRange[];
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
}

export interface TestFootprint {
  readonly testId: string;
  readonly coveredLines: number;
  readonly files: readonly TestFootprintFile[];
}

export interface TestFootprintSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly changedFiles: number;
  readonly tests: number;
}

export interface TestpilotTestFootprint {
  readonly binding: LineMapBinding;
  readonly summary: TestFootprintSummary;
  readonly tests: readonly TestFootprint[];
}

interface MutableLineRange {
  readonly start: number;
  end: number;
}

interface MutableTestFootprint {
  readonly testId: string;
  coveredLines: number;
  readonly files: TestFootprintFile[];
}

function appendOrMergeAdjacent(spans: MutableLineRange[], range: LineRange): void {
  const last = spans.at(-1);
  if (last && range.start === last.end + 1) {
    last.end = range.end;
    return;
  }
  spans.push({ start: range.start, end: range.end });
}

function countRangeLines(ranges: readonly LineRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start + 1;
  return total;
}

/**
 * Inverts `buildTestpilotLineMap` into a deterministic per-test inventory of changed
 * file ranges without expanding files into individual lines.
 *
 * All binding, provenance, attribution, byte-size and work-limit validation is
 * performed by `buildTestpilotLineMap` on the caller-supplied inputs. Adjacent
 * covered spans are merged only within the same test and file path. Explicitly
 * uncovered, uninstrumented and absent (`reported: false`) records remain distinct,
 * including for tests with no attributed hits.
 *
 * Coverage is contextual only: this function never infers a passing check,
 * recommends skipping tests or calls GitHub.
 */
export function buildTestpilotTestFootprint(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  reports: readonly TestCoverageReport[],
): TestpilotTestFootprint {
  const lineMap = buildTestpilotLineMap(binding, changedFiles, reports);
  const byTest = new Map<string, MutableTestFootprint>();
  let associations = 0;

  function countAssociations(count: number): void {
    associations += count;
    if (associations > TEST_FOOTPRINT_MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  }

  for (const file of lineMap.files) {
    const coveredByTest = new Map<string, MutableLineRange[]>();
    for (const range of file.covered) {
      for (const testId of range.testIds) {
        let spans = coveredByTest.get(testId);
        if (!spans) {
          spans = [];
          coveredByTest.set(testId, spans);
        }
        appendOrMergeAdjacent(spans, range);
      }
    }

    for (const fileReport of file.reports) {
      let entry = byTest.get(fileReport.testId);
      if (!entry) {
        entry = { testId: fileReport.testId, coveredLines: 0, files: [] };
        byTest.set(fileReport.testId, entry);
      }

      const covered: readonly LineRange[] = fileReport.reported
        ? (coveredByTest.get(fileReport.testId) ?? [])
        : [];
      const uncovered: readonly LineRange[] = fileReport.reported ? fileReport.uncovered : [];
      const notInstrumented: readonly LineRange[] = fileReport.reported
        ? fileReport.notInstrumented
        : [];

      countAssociations(covered.length + uncovered.length + notInstrumented.length);
      entry.coveredLines += countRangeLines(covered);
      entry.files.push({
        path: file.path,
        reported: fileReport.reported,
        covered,
        uncovered,
        notInstrumented,
      });
    }
  }

  const tests: TestFootprint[] = [...byTest.values()];
  return {
    binding: lineMap.binding,
    summary: {
      changedLines: lineMap.summary.changedLines,
      coveredLines: lineMap.summary.coveredLines,
      changedFiles: lineMap.files.length,
      tests: tests.length,
    },
    tests,
  };
}
