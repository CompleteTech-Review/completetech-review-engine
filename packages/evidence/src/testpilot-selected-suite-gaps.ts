import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const TESTPILOT_MAX_REPORTS = 64;

export interface TestpilotSelectedSuiteGapFile {
  readonly path: string;
  /** Changed lines with at least one positive witness in the selected reports. */
  readonly coveredBySelected: readonly (LineRange & { readonly testIds: readonly string[] })[];
  /** Positively covered changed lines whose every witness belongs to an omitted report. */
  readonly coveredOnlyByOmitted: readonly (LineRange & { readonly testIds: readonly string[] })[];
  /** Changed lines with no positive observation in any supplied report. */
  readonly noPositiveObservation: readonly LineRange[];
}

export interface TestpilotSelectedSuiteGaps {
  readonly binding: LineMapBinding;
  readonly selectedTestIds: readonly string[];
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly selectedCoveredLines: number;
    readonly coveredOnlyByOmittedLines: number;
    readonly noPositiveObservationLines: number;
  };
  readonly files: readonly TestpilotSelectedSuiteGapFile[];
}

/**
 * Partitions changed lines by whether positive per-test coverage survives an explicit
 * test selection. Inputs retain the trusted binding and attribution requirements of
 * `buildTestpilotLineMap`; this function does not establish execution or recommend
 * omitting tests.
 */
export function buildTestpilotSelectedSuiteGaps(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  reports: readonly TestCoverageReport[],
  selectedTestIds: readonly string[],
): TestpilotSelectedSuiteGaps {
  if (!Array.isArray(reports)) throw new NormalizationError('invalid_input');
  const reportCount = reports.length;
  if (!Number.isSafeInteger(reportCount) || reportCount < 0)
    throw new NormalizationError('invalid_input');
  if (reportCount > TESTPILOT_MAX_REPORTS) throw new NormalizationError('size_limit');
  const knownIds = new Set<string>();
  for (let index = 0; index < reportCount; index++) {
    if (!Object.hasOwn(reports, index)) throw new NormalizationError('invalid_input');
    const testId = reports[index]?.testId;
    if (typeof testId === 'string') knownIds.add(testId);
  }
  const changed = indexChangedLines(changedFiles);
  const stableChanges: ChangedFile[] = [...changed].map(([path, lines]) => ({ path, lines }));
  const lineMap = buildTestpilotLineMap(binding, stableChanges, reports);
  if (!Array.isArray(selectedTestIds)) throw new NormalizationError('invalid_input');
  const selectedCount = selectedTestIds.length;
  if (!Number.isSafeInteger(selectedCount) || selectedCount < 0)
    throw new NormalizationError('invalid_input');
  if (selectedCount > TESTPILOT_MAX_REPORTS) throw new NormalizationError('size_limit');
  const requestedIds: string[] = [];
  for (let index = 0; index < selectedCount; index++) {
    if (!Object.hasOwn(selectedTestIds, index)) throw new NormalizationError('invalid_input');
    requestedIds.push(selectedTestIds[index]!);
  }

  const selected = new Set<string>();
  for (const testId of requestedIds) {
    if (typeof testId !== 'string' || selected.has(testId) || !knownIds.has(testId))
      throw new NormalizationError('invalid_input');
    selected.add(testId);
  }
  const selectedIds = [...selected].sort();
  let selectedCoveredLines = 0;
  let coveredOnlyByOmittedLines = 0;
  let noPositiveObservationLines = 0;

  const files = lineMap.files.map((file) => {
    const coveredBySelected: (LineRange & { readonly testIds: readonly string[] })[] = [];
    const coveredOnlyByOmitted: (LineRange & { readonly testIds: readonly string[] })[] = [];
    for (const range of file.covered) {
      if (range.testIds.some((testId) => selected.has(testId))) {
        coveredBySelected.push(range);
        selectedCoveredLines += range.end - range.start + 1;
      } else {
        coveredOnlyByOmitted.push(range);
        coveredOnlyByOmittedLines += range.end - range.start + 1;
      }
    }

    const noPositiveObservation: LineRange[] = [];
    let coveredIndex = 0;
    for (const change of changed.get(file.path) ?? []) {
      let cursor = change.start;
      while (coveredIndex < file.covered.length && file.covered[coveredIndex]!.end < cursor)
        coveredIndex++;
      let index = coveredIndex;
      while (index < file.covered.length && file.covered[index]!.start <= change.end) {
        const positive = file.covered[index]!;
        if (positive.start > cursor)
          noPositiveObservation.push({ start: cursor, end: positive.start - 1 });
        cursor = Math.max(cursor, positive.end + 1);
        if (cursor > change.end) break;
        index++;
      }
      if (cursor <= change.end) noPositiveObservation.push({ start: cursor, end: change.end });
    }
    // Merge adjacent gaps, including those caused by overlapping changed input ranges.
    const mergedGaps: LineRange[] = [];
    for (const range of noPositiveObservation) {
      const last = mergedGaps.at(-1);
      if (last && range.start <= last.end + 1)
        mergedGaps[mergedGaps.length - 1] = {
          start: last.start,
          end: Math.max(last.end, range.end),
        };
      else mergedGaps.push(range);
    }
    noPositiveObservationLines += mergedGaps.reduce(
      (total, range) => total + range.end - range.start + 1,
      0,
    );
    return {
      path: file.path,
      coveredBySelected,
      coveredOnlyByOmitted,
      noPositiveObservation: mergedGaps,
    };
  });

  return {
    binding: lineMap.binding,
    selectedTestIds: selectedIds,
    summary: {
      changedLines: lineMap.summary.changedLines,
      coveredLines: lineMap.summary.coveredLines,
      selectedCoveredLines,
      coveredOnlyByOmittedLines,
      noPositiveObservationLines,
    },
    files,
  };
}
