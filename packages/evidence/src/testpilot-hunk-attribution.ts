import type { LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface TestpilotChangedHunk extends LineRange {
  readonly id: string;
}

export interface TestpilotHunkFile {
  readonly path: string;
  readonly hunks: readonly TestpilotChangedHunk[];
}

export interface TestpilotHunkAttributionEntry extends TestpilotChangedHunk {
  readonly testIds: readonly string[];
  readonly coveredLines: number;
  readonly changedLines: number;
}

export interface TestpilotHunkAttribution {
  readonly binding: LineMapBinding;
  readonly summary: { readonly changedLines: number; readonly coveredLines: number };
  readonly files: readonly {
    readonly path: string;
    readonly hunks: readonly TestpilotHunkAttributionEntry[];
  }[];
}

/**
 * Attributes per-test changed-line coverage to caller-identified diff hunks.
 * Hunk boundaries remain intact even when the line mapper joins adjacent ranges.
 */
export function buildTestpilotHunkAttribution(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
): TestpilotHunkAttribution {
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
  let changedLines = 0;
  let coveredLines = 0;
  const files = mapperInput
    .map((file) => ({ ...file, hunks: [...file.hunks] }))
    .sort((a, b) => compare(a.path, b.path))
    .map((file, fileIndex) => {
      const mapped = lineMap.files[fileIndex];
      if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');
      let rangeIndex = 0;
      const hunks = file.hunks.map((hunk) => {
        const testIds = new Set<string>();
        let covered = 0;
        while (rangeIndex < mapped.covered.length && mapped.covered[rangeIndex]!.end < hunk.start)
          rangeIndex++;
        for (let i = rangeIndex; i < mapped.covered.length; i++) {
          const range = mapped.covered[i]!;
          if (range.start > hunk.end) break;
          const start = Math.max(hunk.start, range.start);
          const end = Math.min(hunk.end, range.end);
          covered += end - start + 1;
          for (const testId of range.testIds) testIds.add(testId);
        }
        const ids = [...testIds].sort(compare);
        associations += ids.length;
        if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
        const changed = hunk.end - hunk.start + 1;
        changedLines += changed;
        coveredLines += covered;
        return { ...hunk, testIds: ids, coveredLines: covered, changedLines: changed };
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
    summary: { changedLines, coveredLines },
    files,
  };
}
