import type { LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotHunkAttribution,
  type TestpilotHunkFile,
} from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const MAX_GREEDY_WORK = 1_000_000;
const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface TestpilotHunkCoverWitness {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly selectedTestIds: readonly string[];
  readonly uncovered: readonly LineRange[];
  readonly coveredLines: number;
  readonly changedLines: number;
  readonly fullyCovered: boolean;
}

/** Selects a deterministic greedy per-hunk set of tests explaining observed line coverage. */
export function buildTestpilotHunkCoverWitness(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): {
  readonly binding: LineMapBinding;
  readonly summary: { readonly changedLines: number; readonly coveredLines: number };
  readonly files: readonly {
    readonly path: string;
    readonly hunks: readonly TestpilotHunkCoverWitness[];
  }[];
} {
  const attribution = buildTestpilotHunkAttribution(binding, changedFiles, reports);
  const lineMap = buildTestpilotLineMap(
    binding,
    changedFiles.map((file) => ({ path: file.path, lines: file.hunks })),
    reports,
  );
  let work = 0;
  let associations = 0;
  const files = attribution.files.map((file, fileIndex) => {
    const mapped = lineMap.files[fileIndex];
    if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');
    let rangeIndex = 0;
    const hunks = file.hunks.map((hunk) => {
      while (rangeIndex < mapped.covered.length && mapped.covered[rangeIndex]!.end < hunk.start)
        rangeIndex++;
      const segments: { start: number; end: number; testIds: readonly string[] }[] = [];
      for (let i = rangeIndex; i < mapped.covered.length; i++) {
        const range = mapped.covered[i]!;
        if (range.start > hunk.end) break;
        const start = Math.max(hunk.start, range.start);
        const end = Math.min(hunk.end, range.end);
        if (start <= end) segments.push({ start, end, testIds: range.testIds });
      }

      const candidates = [...new Set(segments.flatMap((segment) => segment.testIds))].sort(compare);
      const selected: string[] = [];
      const selectedSet = new Set<string>();
      const coveredSegments = new Set<number>();
      while (true) {
        let bestId: string | undefined;
        let bestGain = 0;
        for (const testId of candidates) {
          if (selectedSet.has(testId)) continue;
          let gain = 0;
          for (let i = 0; i < segments.length; i++) {
            if (++work > MAX_GREEDY_WORK) throw new NormalizationError('size_limit');
            if (!coveredSegments.has(i) && segments[i]!.testIds.includes(testId))
              gain += segments[i]!.end - segments[i]!.start + 1;
          }
          if (
            gain > bestGain ||
            (gain === bestGain && gain > 0 && bestId !== undefined && compare(testId, bestId) < 0)
          ) {
            bestId = testId;
            bestGain = gain;
          }
        }
        if (bestId === undefined || bestGain === 0) break;
        selected.push(bestId);
        selectedSet.add(bestId);
        for (let i = 0; i < segments.length; i++)
          if (segments[i]!.testIds.includes(bestId)) coveredSegments.add(i);
      }

      const uncovered: LineRange[] = [];
      let cursor = hunk.start;
      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i]!;
        if (cursor < segment.start) uncovered.push({ start: cursor, end: segment.start - 1 });
        if (!coveredSegments.has(i)) uncovered.push({ start: segment.start, end: segment.end });
        cursor = segment.end + 1;
      }
      if (cursor <= hunk.end) uncovered.push({ start: cursor, end: hunk.end });
      const changedLines = hunk.end - hunk.start + 1;
      const coveredLines =
        changedLines - uncovered.reduce((total, range) => total + range.end - range.start + 1, 0);
      if (coveredLines !== hunk.coveredLines) throw new NormalizationError('invalid_changed_lines');
      associations += selected.length;
      if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
      return {
        id: hunk.id,
        start: hunk.start,
        end: hunk.end,
        selectedTestIds: selected,
        uncovered,
        coveredLines,
        changedLines,
        fullyCovered: uncovered.length === 0,
      };
    });
    return { path: file.path, hunks };
  });
  return { binding: attribution.binding, summary: attribution.summary, files };
}
