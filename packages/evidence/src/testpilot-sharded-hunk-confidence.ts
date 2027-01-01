import { NormalizationError } from './sarif.js';
import type { TestpilotChangedHunk, TestpilotHunkFile } from './testpilot-hunk-attribution.js';
import type { LineMapBinding } from './testpilot-line-map.js';
import type {
  ExpectedTestShard,
  MissingTestShard,
  TestCoverageShard,
  TestShardStatus,
} from './testpilot-report-shards.js';
import {
  buildTestpilotShardCoverageConfidence,
  type ShardCoverageConfidenceRange,
  type ShardCoverageConfidenceSummary,
} from './testpilot-shard-coverage-confidence.js';

const MAX_ASSOCIATIONS = 100_000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type HunkCoverageConfidenceLevel =
  'complete_test_covered' | 'incomplete_tests_only' | 'mixed' | 'no_observed_hits';

export interface ShardedHunkConfidenceEntry extends TestpilotChangedHunk {
  readonly confidence: HunkCoverageConfidenceLevel;
  readonly hasIncompleteOnlyCoverage: boolean;
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly completeTestCoveredLines: number;
  readonly incompleteOnlyCoveredLines: number;
  readonly unobservedLines: number;
  readonly completeTestIds: readonly string[];
  readonly incompleteTestIds: readonly string[];
  readonly ranges: readonly ShardCoverageConfidenceRange[];
}

export interface ShardedHunkConfidenceFile {
  readonly path: string;
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly completeTestCoveredLines: number;
  readonly incompleteOnlyCoveredLines: number;
  readonly unobservedLines: number;
  readonly hunks: readonly ShardedHunkConfidenceEntry[];
}

export interface ShardedHunkConfidenceSummary extends ShardCoverageConfidenceSummary {
  readonly unobservedLines: number;
}

export interface TestpilotShardedHunkConfidence {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly complete: boolean;
  readonly summary: ShardedHunkConfidenceSummary;
  readonly tests: readonly TestShardStatus[];
  readonly missing: readonly MissingTestShard[];
  readonly files: readonly ShardedHunkConfidenceFile[];
}

function classifyHunk(
  completeTestCoveredLines: number,
  incompleteOnlyCoveredLines: number,
): HunkCoverageConfidenceLevel {
  if (completeTestCoveredLines > 0 && incompleteOnlyCoveredLines > 0) return 'mixed';
  if (completeTestCoveredLines > 0) return 'complete_test_covered';
  if (incompleteOnlyCoveredLines > 0) return 'incomplete_tests_only';
  return 'no_observed_hits';
}

/**
 * Projects file-level shard coverage confidence ranges from
 * `buildTestpilotShardCoverageConfidence` back onto caller-identified diff hunks.
 *
 * Hunk boundaries remain intact even when adjacent hunks share a coalesced confidence range.
 * Every changed line is counted once as complete-test-covered, incomplete-tests-only, or
 * having no observed hits. Missing shards are never treated as test failures or positive hits.
 * Results remain `model_inferred` contextual evidence only.
 */
export function buildTestpilotShardedHunkConfidence(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotShardedHunkConfidence {
  if (!Array.isArray(changedFiles)) throw new NormalizationError('invalid_changed_lines');

  const mapperInput: { path: string; hunks: TestpilotChangedHunk[] }[] = [];
  const fileCount = changedFiles.length;
  for (let fileIndex = 0; fileIndex < fileCount; fileIndex++) {
    if (!Object.hasOwn(changedFiles, fileIndex))
      throw new NormalizationError('invalid_changed_lines');
    const file = changedFiles[fileIndex];
    if (!file) throw new NormalizationError('invalid_changed_lines');
    const path = file.path;
    const sourceHunks = file.hunks;
    if (!Array.isArray(sourceHunks)) throw new NormalizationError('invalid_changed_lines');

    const identities = new Set<string>();
    const hunks: TestpilotChangedHunk[] = [];
    const hunkCount = sourceHunks.length;
    for (let hunkIndex = 0; hunkIndex < hunkCount; hunkIndex++) {
      if (!Object.hasOwn(sourceHunks, hunkIndex))
        throw new NormalizationError('invalid_changed_lines');
      const sourceHunk = sourceHunks[hunkIndex];
      if (!sourceHunk) throw new NormalizationError('invalid_changed_lines');
      const { id, start, end } = sourceHunk;
      if (
        typeof id !== 'string' ||
        !ID_PATTERN.test(id) ||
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
    for (let i = 1; i < hunks.length; i++) {
      if (hunks[i]!.start <= hunks[i - 1]!.end)
        throw new NormalizationError('invalid_changed_lines');
    }
    mapperInput.push({ path, hunks });
  }

  // Delegates path uniqueness, repository/head binding, shard provenance, duplicate/conflict
  // detection, LCOV/Cobertura normalization, and size limits to the existing confidence layer.
  const fileConfidence = buildTestpilotShardCoverageConfidence(
    binding,
    mapperInput.map(({ path, hunks }) => ({ path, lines: hunks })),
    expected,
    shards,
  );

  const sortedFiles = [...mapperInput].sort((a, b) => compare(a.path, b.path));
  if (sortedFiles.length !== fileConfidence.files.length)
    throw new NormalizationError('invalid_input');

  let associations = 0;
  let totalChangedLines = 0;
  let totalCoveredLines = 0;
  let totalCompleteTestCoveredLines = 0;
  let totalIncompleteOnlyCoveredLines = 0;

  const files: ShardedHunkConfidenceFile[] = sortedFiles.map((file, fileIndex) => {
    const mapped = fileConfidence.files[fileIndex];
    if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');

    let rangeIndex = 0;
    let fileChangedLines = 0;
    let fileCoveredLines = 0;
    let fileCompleteTestCoveredLines = 0;
    let fileIncompleteOnlyCoveredLines = 0;

    const hunks: ShardedHunkConfidenceEntry[] = file.hunks.map((hunk) => {
      const completeTestIds = new Set<string>();
      const incompleteTestIds = new Set<string>();
      const ranges: ShardCoverageConfidenceRange[] = [];
      let completeTestCoveredLines = 0;
      let incompleteOnlyCoveredLines = 0;

      while (rangeIndex < mapped.ranges.length && mapped.ranges[rangeIndex]!.end < hunk.start) {
        rangeIndex++;
      }

      for (let i = rangeIndex; i < mapped.ranges.length; i++) {
        const range = mapped.ranges[i]!;
        if (range.start > hunk.end) break;
        const start = Math.max(hunk.start, range.start);
        const end = Math.min(hunk.end, range.end);
        const lineCount = end - start + 1;

        if (range.confidence === 'complete_test_covered') completeTestCoveredLines += lineCount;
        else incompleteOnlyCoveredLines += lineCount;

        for (const testId of range.completeTestIds) completeTestIds.add(testId);
        for (const testId of range.incompleteTestIds) incompleteTestIds.add(testId);

        ranges.push({
          start,
          end,
          confidence: range.confidence,
          completeTestIds: [...range.completeTestIds],
          incompleteTestIds: [...range.incompleteTestIds],
        });
      }

      const sortedCompleteTestIds = [...completeTestIds].sort(compare);
      const sortedIncompleteTestIds = [...incompleteTestIds].sort(compare);
      associations += sortedCompleteTestIds.length + sortedIncompleteTestIds.length;
      if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');

      const changedLines = hunk.end - hunk.start + 1;
      const coveredLines = completeTestCoveredLines + incompleteOnlyCoveredLines;
      const unobservedLines = changedLines - coveredLines;

      fileChangedLines += changedLines;
      fileCoveredLines += coveredLines;
      fileCompleteTestCoveredLines += completeTestCoveredLines;
      fileIncompleteOnlyCoveredLines += incompleteOnlyCoveredLines;

      return {
        ...hunk,
        confidence: classifyHunk(completeTestCoveredLines, incompleteOnlyCoveredLines),
        hasIncompleteOnlyCoverage: incompleteOnlyCoveredLines > 0,
        changedLines,
        coveredLines,
        completeTestCoveredLines,
        incompleteOnlyCoveredLines,
        unobservedLines,
        completeTestIds: sortedCompleteTestIds,
        incompleteTestIds: sortedIncompleteTestIds,
        ranges,
      };
    });

    if (
      fileCoveredLines !== mapped.coveredLines ||
      fileCompleteTestCoveredLines !== mapped.completeTestCoveredLines ||
      fileIncompleteOnlyCoveredLines !== mapped.incompleteOnlyCoveredLines
    ) {
      throw new NormalizationError('invalid_changed_lines');
    }

    totalChangedLines += fileChangedLines;
    totalCoveredLines += fileCoveredLines;
    totalCompleteTestCoveredLines += fileCompleteTestCoveredLines;
    totalIncompleteOnlyCoveredLines += fileIncompleteOnlyCoveredLines;

    return {
      path: file.path,
      changedLines: fileChangedLines,
      coveredLines: fileCoveredLines,
      completeTestCoveredLines: fileCompleteTestCoveredLines,
      incompleteOnlyCoveredLines: fileIncompleteOnlyCoveredLines,
      unobservedLines: fileChangedLines - fileCoveredLines,
      hunks,
    };
  });

  if (
    totalChangedLines !== fileConfidence.summary.changedLines ||
    totalCoveredLines !== fileConfidence.summary.coveredLines ||
    totalCompleteTestCoveredLines !== fileConfidence.summary.completeTestCoveredLines ||
    totalIncompleteOnlyCoveredLines !== fileConfidence.summary.incompleteOnlyCoveredLines
  ) {
    throw new NormalizationError('invalid_changed_lines');
  }

  return {
    binding: fileConfidence.binding,
    evidenceLevel: 'model_inferred',
    complete: fileConfidence.complete,
    summary: {
      ...fileConfidence.summary,
      unobservedLines: totalChangedLines - totalCoveredLines,
    },
    tests: fileConfidence.tests,
    missing: fileConfidence.missing,
    files,
  };
}
