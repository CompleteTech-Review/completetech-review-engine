import type { LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import type { TestpilotChangedHunk, TestpilotHunkFile } from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface MutableLineRange {
  readonly start: number;
  end: number;
}

export interface TestpilotHunkTestObservation {
  readonly testId: string;
  readonly reported: boolean;
  readonly covered: readonly LineRange[];
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
  readonly coveredLines: number;
  readonly uncoveredLines: number;
  readonly notInstrumentedLines: number;
}

export interface TestpilotHunkObservationEntry extends TestpilotChangedHunk {
  readonly testIds: readonly string[];
  readonly coveredLines: number;
  readonly changedLines: number;
  readonly tests: readonly TestpilotHunkTestObservation[];
}

export interface TestpilotHunkObservationGaps {
  readonly binding: LineMapBinding;
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly changedFiles: number;
    readonly hunks: number;
    readonly tests: number;
  };
  readonly files: readonly {
    readonly path: string;
    readonly hunks: readonly TestpilotHunkObservationEntry[];
  }[];
}

function appendOrMergeAdjacent(spans: MutableLineRange[], start: number, end: number): void {
  const last = spans.at(-1);
  if (last && start === last.end + 1) {
    last.end = end;
    return;
  }
  spans.push({ start, end });
}

function intersectSortedRanges(
  ranges: readonly LineRange[],
  startIndex: number,
  hunkStart: number,
  hunkEnd: number,
): { nextIndex: number; clipped: LineRange[]; lines: number } {
  let index = startIndex;
  while (index < ranges.length && ranges[index]!.end < hunkStart) index++;
  const clipped: LineRange[] = [];
  let lines = 0;
  for (let i = index; i < ranges.length; i++) {
    const range = ranges[i]!;
    if (range.start > hunkEnd) break;
    const start = Math.max(hunkStart, range.start);
    const end = Math.min(hunkEnd, range.end);
    clipped.push({ start, end });
    lines += end - start + 1;
  }
  return { nextIndex: index, clipped, lines };
}

/**
 * Explains why each changed hunk has or lacks observed hits from every trusted
 * per-test coverage report without expanding large spans into individual lines.
 *
 * All binding, provenance, attribution, byte-size and work-limit validation is
 * delegated to `buildTestpilotLineMap`. Hunk boundaries remain distinct even
 * when adjacent hunks share a mapper interval, and hunk IDs may repeat across
 * different files.
 *
 * Absent evidence (omitted files, uninstrumented lines, or empty reports) does
 * not establish that a test failed or passed; this projection is contextual
 * coverage only and performs no CI reads or public exports.
 */
export function buildTestpilotHunkObservationGaps(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): TestpilotHunkObservationGaps {
  if (!Array.isArray(changedFiles)) throw new NormalizationError('invalid_changed_lines');
  const fileCount = changedFiles.length;
  const mapperInput: { path: string; hunks: TestpilotChangedHunk[] }[] = [];
  for (let fileIndex = 0; fileIndex < fileCount; fileIndex++) {
    if (!Object.hasOwn(changedFiles, fileIndex))
      throw new NormalizationError('invalid_changed_lines');
    const file = changedFiles[fileIndex];
    if (!file) throw new NormalizationError('invalid_changed_lines');
    const path = file.path;
    const sourceHunks = file.hunks;
    if (!Array.isArray(sourceHunks)) throw new NormalizationError('invalid_changed_lines');
    const hunkCount = sourceHunks.length;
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
        !/^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u.test(id) ||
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
    for (let i = 1; i < hunks.length; i++)
      if (hunks[i]!.start <= hunks[i - 1]!.end)
        throw new NormalizationError('invalid_changed_lines');
    mapperInput.push({ path, hunks });
  }

  // The mapper validates paths, file uniqueness, report bindings and coverage input once.
  const lineMap = buildTestpilotLineMap(
    binding,
    mapperInput.map(({ path, hunks }) => ({ path, lines: hunks })),
    reports,
  );

  let associations = 0;
  function countAssociations(count: number): void {
    associations += count;
    if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  }

  let changedLines = 0;
  let coveredLines = 0;
  let totalHunks = 0;
  let totalTests = 0;

  const files = mapperInput
    .map((file) => ({ ...file, hunks: [...file.hunks] }))
    .sort((a, b) => compare(a.path, b.path))
    .map((file, fileIndex) => {
      const mapped = lineMap.files[fileIndex];
      if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');
      if (fileIndex === 0) totalTests = mapped.reports.length;

      let coveredIndex = 0;
      const uncoveredIndices = new Array<number>(mapped.reports.length).fill(0);
      const notInstrumentedIndices = new Array<number>(mapped.reports.length).fill(0);

      const hunks: TestpilotHunkObservationEntry[] = file.hunks.map((hunk) => {
        const testIds = new Set<string>();
        const coveredByTest = new Map<string, { spans: MutableLineRange[]; lines: number }>();
        let hunkCovered = 0;

        while (
          coveredIndex < mapped.covered.length &&
          mapped.covered[coveredIndex]!.end < hunk.start
        )
          coveredIndex++;
        for (let i = coveredIndex; i < mapped.covered.length; i++) {
          const range = mapped.covered[i]!;
          if (range.start > hunk.end) break;
          const start = Math.max(hunk.start, range.start);
          const end = Math.min(hunk.end, range.end);
          const spanLines = end - start + 1;
          hunkCovered += spanLines;
          for (const testId of range.testIds) {
            testIds.add(testId);
            let entry = coveredByTest.get(testId);
            if (!entry) {
              entry = { spans: [], lines: 0 };
              coveredByTest.set(testId, entry);
            }
            appendOrMergeAdjacent(entry.spans, start, end);
            entry.lines += spanLines;
          }
        }

        const ids = [...testIds].sort(compare);
        countAssociations(ids.length);

        const tests: TestpilotHunkTestObservation[] = mapped.reports.map(
          (fileReport, reportIndex) => {
            if (!fileReport.reported) {
              countAssociations(1);
              return {
                testId: fileReport.testId,
                reported: false,
                covered: [],
                uncovered: [],
                notInstrumented: [],
                coveredLines: 0,
                uncoveredLines: 0,
                notInstrumentedLines: 0,
              };
            }

            const coveredEntry = coveredByTest.get(fileReport.testId);
            const covered = coveredEntry ? coveredEntry.spans : [];
            const testCoveredLines = coveredEntry ? coveredEntry.lines : 0;

            const uncoveredResult = intersectSortedRanges(
              fileReport.uncovered,
              uncoveredIndices[reportIndex]!,
              hunk.start,
              hunk.end,
            );
            uncoveredIndices[reportIndex] = uncoveredResult.nextIndex;

            const notInstrumentedResult = intersectSortedRanges(
              fileReport.notInstrumented,
              notInstrumentedIndices[reportIndex]!,
              hunk.start,
              hunk.end,
            );
            notInstrumentedIndices[reportIndex] = notInstrumentedResult.nextIndex;

            countAssociations(
              1 +
                covered.length +
                uncoveredResult.clipped.length +
                notInstrumentedResult.clipped.length,
            );

            return {
              testId: fileReport.testId,
              reported: true,
              covered,
              uncovered: uncoveredResult.clipped,
              notInstrumented: notInstrumentedResult.clipped,
              coveredLines: testCoveredLines,
              uncoveredLines: uncoveredResult.lines,
              notInstrumentedLines: notInstrumentedResult.lines,
            };
          },
        );

        const changed = hunk.end - hunk.start + 1;
        changedLines += changed;
        coveredLines += hunkCovered;
        totalHunks++;
        return {
          ...hunk,
          testIds: ids,
          coveredLines: hunkCovered,
          changedLines: changed,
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
    summary: {
      changedLines,
      coveredLines,
      changedFiles: files.length,
      hunks: totalHunks,
      tests: totalTests,
    },
    files,
  };
}
