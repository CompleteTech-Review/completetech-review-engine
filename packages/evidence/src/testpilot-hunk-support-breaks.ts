import { NormalizationError } from './sarif.js';
import type { TestpilotChangedHunk, TestpilotHunkFile } from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface TestpilotHunkSupportBreak {
  readonly path: string;
  readonly hunkId: string;
  readonly leftEndLine: number;
  readonly rightStartLine: number;
  readonly leftTestIds: readonly string[];
  readonly rightTestIds: readonly string[];
}

export interface TestpilotHunkSupportBreaks {
  readonly binding: LineMapBinding;
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly breakCount: number;
  };
  readonly breaks: readonly TestpilotHunkSupportBreak[];
}

function areDisjointSorted(left: readonly string[], right: readonly string[]): boolean {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const ord = compare(left[i]!, right[j]!);
    if (ord === 0) return false;
    if (ord < 0) i++;
    else j++;
  }
  return true;
}

/**
 * Identifies adjacent covered line ranges inside each changed hunk whose sorted
 * test ID sets are disjoint. Results are mapping evidence only and never bridge
 * uncovered intervals, separate hunks, or file boundaries.
 */
export function buildTestpilotHunkSupportBreaks(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): TestpilotHunkSupportBreaks {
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
  const breaks: TestpilotHunkSupportBreak[] = [];
  let associations = 0;
  const sortedFiles = mapperInput
    .map((file) => ({ path: file.path, hunks: [...file.hunks] }))
    .sort((a, b) => compare(a.path, b.path));

  for (let fileIndex = 0; fileIndex < sortedFiles.length; fileIndex++) {
    const file = sortedFiles[fileIndex]!;
    const mapped = lineMap.files[fileIndex];
    if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');
    let rangeIndex = 0;
    for (const hunk of file.hunks) {
      while (rangeIndex < mapped.covered.length && mapped.covered[rangeIndex]!.end < hunk.start)
        rangeIndex++;
      let previous: { end: number; testIds: readonly string[] } | undefined;
      for (let i = rangeIndex; i < mapped.covered.length; i++) {
        const range = mapped.covered[i]!;
        if (range.start > hunk.end) break;
        const start = Math.max(hunk.start, range.start);
        const end = Math.min(hunk.end, range.end);
        if (
          previous !== undefined &&
          previous.end + 1 === start &&
          areDisjointSorted(previous.testIds, range.testIds)
        ) {
          associations += previous.testIds.length + range.testIds.length;
          if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
          breaks.push({
            path: file.path,
            hunkId: hunk.id,
            leftEndLine: previous.end,
            rightStartLine: start,
            leftTestIds: [...previous.testIds],
            rightTestIds: [...range.testIds],
          });
        }
        previous = { end, testIds: range.testIds };
      }
    }
  }

  return {
    binding: lineMap.binding,
    summary: {
      changedLines: lineMap.summary.changedLines,
      coveredLines: lineMap.summary.coveredLines,
      breakCount: breaks.length,
    },
    breaks,
  };
}
