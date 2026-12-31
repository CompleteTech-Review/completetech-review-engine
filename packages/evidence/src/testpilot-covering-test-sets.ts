import type { ChangedFile, LineRange } from './changed-lines.js';
import { indexChangedLines } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import type { LineMapBinding } from './testpilot-line-map.js';

interface CoveringLineMap {
  readonly binding: LineMapBinding;
  readonly files: readonly {
    readonly path: string;
    readonly covered: readonly (LineRange & { readonly testIds: readonly string[] })[];
    readonly reports: readonly {
      readonly testId: string;
      readonly reported: boolean;
      readonly uncovered: readonly LineRange[];
      readonly notInstrumented: readonly LineRange[];
    }[];
  }[];
}

export interface TestpilotCoveringTestSet {
  readonly path: string;
  readonly range: LineRange;
  readonly fullyCoveringTestIds: readonly string[];
  readonly partiallyCoveringTestIds: readonly string[];
  readonly noCoverage: readonly LineRange[];
  readonly missingReportTestIds: readonly string[];
  readonly explicitlyUncoveredTestIds: readonly string[];
  readonly notInstrumentedTestIds: readonly string[];
}

export interface TestpilotCoveringTestSets {
  readonly binding: LineMapBinding;
  readonly selections: readonly TestpilotCoveringTestSet[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function intersect(left: LineRange, right: LineRange): LineRange | undefined {
  const start = Math.max(left.start, right.start);
  const end = Math.min(left.end, right.end);
  return start <= end ? { start, end } : undefined;
}

function coveredLines(range: LineRange, intervals: readonly LineRange[]): number {
  let total = 0;
  for (const interval of intervals) {
    const overlap = intersect(range, interval);
    if (overlap) total += overlap.end - overlap.start + 1;
  }
  return total;
}

function gaps(range: LineRange, intervals: readonly LineRange[]): LineRange[] {
  const result: LineRange[] = [];
  let next = range.start;
  for (const interval of intervals) {
    const overlap = intersect(range, interval);
    if (!overlap) continue;
    if (next < overlap.start) result.push({ start: next, end: overlap.start - 1 });
    next = Math.max(next, overlap.end + 1);
  }
  if (next <= range.end) result.push({ start: next, end: range.end });
  return result;
}

/** Internal query over an already validated, repository and head bound TestPilot line map. */
export function buildTestpilotCoveringTestSets(
  lineMap: CoveringLineMap,
  changedFiles: readonly ChangedFile[],
  selections: readonly ChangedFile[],
): TestpilotCoveringTestSets {
  if (!lineMap || !Array.isArray(lineMap.files)) throw new NormalizationError('invalid_input');
  const indexed = new Map(lineMap.files.map((file) => [file.path, file]));
  const changed = indexChangedLines(changedFiles);
  const requested = indexChangedLines(selections);
  const output: TestpilotCoveringTestSet[] = [];

  for (const [path, ranges] of requested) {
    const file = indexed.get(path);
    if (!file) throw new NormalizationError('invalid_changed_lines');
    for (const range of ranges) {
      const allowed = changed.get(path) ?? [];
      if (coveredLines(range, allowed) !== range.end - range.start + 1)
        throw new NormalizationError('invalid_changed_lines');
      const intervals = file.covered
        .map((covered) => ({ range: intersect(range, covered), testIds: covered.testIds }))
        .filter((item): item is { range: LineRange; testIds: readonly string[] } => !!item.range);
      const testIds = new Set(file.reports.map((report) => report.testId));
      const foundCoverage = new Map<string, LineRange[]>();
      for (const interval of intervals)
        for (const testId of interval.testIds) {
          const spans = foundCoverage.get(testId) ?? [];
          spans.push(interval.range);
          foundCoverage.set(testId, spans);
        }
      const fullyCoveringTestIds: string[] = [];
      const partiallyCoveringTestIds: string[] = [];
      for (const testId of [...testIds].sort(compare)) {
        const count = coveredLines(range, foundCoverage.get(testId) ?? []);
        if (count === range.end - range.start + 1) fullyCoveringTestIds.push(testId);
        else if (count > 0) partiallyCoveringTestIds.push(testId);
      }
      const missingReportTestIds: string[] = [];
      const explicitlyUncoveredTestIds: string[] = [];
      const notInstrumentedTestIds: string[] = [];
      for (const report of file.reports) {
        if (!report.reported) missingReportTestIds.push(report.testId);
        else {
          if (coveredLines(range, report.uncovered) > 0)
            explicitlyUncoveredTestIds.push(report.testId);
          if (coveredLines(range, report.notInstrumented) > 0)
            notInstrumentedTestIds.push(report.testId);
        }
      }
      output.push({
        path,
        range,
        fullyCoveringTestIds,
        partiallyCoveringTestIds,
        noCoverage: gaps(range, intervals.map((interval) => interval.range)),
        missingReportTestIds: missingReportTestIds.sort(compare),
        explicitlyUncoveredTestIds: explicitlyUncoveredTestIds.sort(compare),
        notInstrumentedTestIds: notInstrumentedTestIds.sort(compare),
      });
    }
  }
  return { binding: lineMap.binding, selections: output };
}
