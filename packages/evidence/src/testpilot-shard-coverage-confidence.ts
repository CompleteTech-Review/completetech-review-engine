import type { ChangedFile, LineRange } from './changed-lines.js';
import type { LineMapBinding } from './testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  type ExpectedTestShard,
  type MissingTestShard,
  type TestCoverageShard,
  type TestShardStatus,
} from './testpilot-report-shards.js';

export type ShardCoverageConfidenceLevel = 'complete_test_covered' | 'incomplete_tests_only';

export interface ShardCoverageConfidenceRange extends LineRange {
  readonly confidence: ShardCoverageConfidenceLevel;
  readonly completeTestIds: readonly string[];
  readonly incompleteTestIds: readonly string[];
}

export interface ShardCoverageConfidenceFile {
  readonly path: string;
  readonly completeTestCoveredLines: number;
  readonly incompleteOnlyCoveredLines: number;
  readonly coveredLines: number;
  readonly ranges: readonly ShardCoverageConfidenceRange[];
}

export interface ShardCoverageConfidenceSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly completeTestCoveredLines: number;
  readonly incompleteOnlyCoveredLines: number;
  readonly expectedShards: number;
  readonly receivedShards: number;
  readonly missingShards: number;
  readonly completeTests: number;
  readonly incompleteTests: number;
}

export interface TestpilotShardCoverageConfidence {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly complete: boolean;
  readonly summary: ShardCoverageConfidenceSummary;
  readonly tests: readonly TestShardStatus[];
  readonly missing: readonly MissingTestShard[];
  readonly files: readonly ShardCoverageConfidenceFile[];
}

interface MutableConfidenceRange {
  readonly start: number;
  end: number;
  readonly confidence: ShardCoverageConfidenceLevel;
  readonly completeTestIds: readonly string[];
  readonly incompleteTestIds: readonly string[];
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Classifies covered changed lines produced by `composeTestpilotReportShards` according to
 * whether each line is covered by at least one fully reported test or solely by tests with
 * missing shards.
 *
 * Results remain `model_inferred` contextual evidence only: this function does not execute
 * tests, infer positive hits from missing data, or choose a CI policy.
 */
export function buildTestpilotShardCoverageConfidence(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotShardCoverageConfidence {
  const shardMap = composeTestpilotReportShards(binding, changedFiles, expected, shards);
  const testComplete = new Map<string, boolean>();
  let completeTests = 0;
  let incompleteTests = 0;

  for (const test of shardMap.tests) {
    testComplete.set(test.testId, test.complete);
    if (test.complete) completeTests++;
    else incompleteTests++;
  }

  let totalCompleteTestCoveredLines = 0;
  let totalIncompleteOnlyCoveredLines = 0;

  const files: ShardCoverageConfidenceFile[] = shardMap.files.map((file) => {
    const ranges: MutableConfidenceRange[] = [];
    let completeTestCoveredLines = 0;
    let incompleteOnlyCoveredLines = 0;

    for (const coveredRange of file.covered) {
      const completeTestIds: string[] = [];
      const incompleteTestIds: string[] = [];

      for (const testId of coveredRange.testIds) {
        if (testComplete.get(testId)) completeTestIds.push(testId);
        else incompleteTestIds.push(testId);
      }

      const confidence: ShardCoverageConfidenceLevel =
        completeTestIds.length > 0 ? 'complete_test_covered' : 'incomplete_tests_only';
      const lineCount = coveredRange.end - coveredRange.start + 1;

      if (confidence === 'complete_test_covered') completeTestCoveredLines += lineCount;
      else incompleteOnlyCoveredLines += lineCount;

      const prev = ranges.at(-1);
      if (
        prev &&
        prev.end + 1 === coveredRange.start &&
        prev.confidence === confidence &&
        sameStringList(prev.completeTestIds, completeTestIds) &&
        sameStringList(prev.incompleteTestIds, incompleteTestIds)
      ) {
        prev.end = coveredRange.end;
      } else {
        ranges.push({
          start: coveredRange.start,
          end: coveredRange.end,
          confidence,
          completeTestIds,
          incompleteTestIds,
        });
      }
    }

    totalCompleteTestCoveredLines += completeTestCoveredLines;
    totalIncompleteOnlyCoveredLines += incompleteOnlyCoveredLines;

    return {
      path: file.path,
      completeTestCoveredLines,
      incompleteOnlyCoveredLines,
      coveredLines: completeTestCoveredLines + incompleteOnlyCoveredLines,
      ranges,
    };
  });

  return {
    binding: shardMap.binding,
    evidenceLevel: 'model_inferred',
    complete: shardMap.complete,
    summary: {
      changedLines: shardMap.summary.changedLines,
      coveredLines: shardMap.summary.coveredLines,
      completeTestCoveredLines: totalCompleteTestCoveredLines,
      incompleteOnlyCoveredLines: totalIncompleteOnlyCoveredLines,
      expectedShards: shardMap.summary.expectedShards,
      receivedShards: shardMap.summary.receivedShards,
      missingShards: shardMap.summary.missingShards,
      completeTests,
      incompleteTests,
    },
    tests: shardMap.tests,
    missing: shardMap.missing,
    files,
  };
}
