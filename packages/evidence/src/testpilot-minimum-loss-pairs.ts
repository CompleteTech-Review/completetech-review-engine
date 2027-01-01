import type { LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import type { LineMapBinding } from './testpilot-line-map.js';
import {
  buildTestpilotUniqueLineCoverage,
  UNIQUE_LINE_COVERAGE_MAX_RANGES,
  UNIQUE_LINE_COVERAGE_MAX_TESTS,
  type ExclusiveCoveredRange,
  type NoHitRange,
  type TestUniqueCoverageProjection,
  type UniqueLineCoverageInput,
} from './testpilot-unique-line-coverage.js';

export const MINIMUM_LOSS_PAIRS_MAX_TESTS = UNIQUE_LINE_COVERAGE_MAX_TESTS;
export const MINIMUM_LOSS_PAIRS_MAX_RANGES = UNIQUE_LINE_COVERAGE_MAX_RANGES;
export const MINIMUM_LOSS_PAIRS_MAX_OBSERVED_PAIRS =
  (MINIMUM_LOSS_PAIRS_MAX_TESTS * (MINIMUM_LOSS_PAIRS_MAX_TESTS - 1)) / 2;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type MinimumLossPairsInput = UniqueLineCoverageInput;

export interface PairCoveredRange extends LineRange {
  readonly testIds: readonly [string, string];
}

export interface MinimumLossPairFileRanges {
  readonly path: string;
  readonly ranges: readonly LineRange[];
  readonly lineCount: number;
}

export interface MinimumLossPairProjection {
  readonly testIds: readonly [string, string];
  readonly lineCount: number;
  readonly files: readonly MinimumLossPairFileRanges[];
}

export interface MinimumLossPairsFileProjection {
  readonly path: string;
  readonly changedLineCount: number;
  readonly singleTestRanges: readonly ExclusiveCoveredRange[];
  readonly pairOnlyRanges: readonly PairCoveredRange[];
  readonly threeOrMoreContributorLineCount: number;
  readonly noHitRanges: readonly NoHitRange[];
}

export interface MinimumLossPairsProjection {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly executionClaimed: false;
  readonly suiteSelectionClaimed: false;
  readonly exclusivityClaimed: true;
  readonly inventoryTestIds: readonly string[];
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly singleTestLines: number;
    readonly pairOnlyLines: number;
    readonly threeOrMoreContributorLines: number;
    readonly noHitLines: number;
    readonly observedPairCount: number;
  };
  readonly singleTestExposure: readonly TestUniqueCoverageProjection[];
  readonly files: readonly MinimumLossPairsFileProjection[];
  readonly byPair: readonly MinimumLossPairProjection[];
}

function countLines(ranges: readonly LineRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start + 1;
  return total;
}

interface PairAccumulator {
  readonly testIds: readonly [string, string];
  readonly files: Map<string, LineRange[]>;
}

/**
 * Identifies changed lines that would lose all observed coverage if exactly two
 * specific tests disappeared together. Builds directly on
 * `buildTestpilotUniqueLineCoverage` and its complete, binding-matched inventory
 * checks. Single-test exposure is kept separate from pair-only loss, and lines
 * with three or more contributors are never counted in any pair.
 *
 * Work is bounded by observed contributors without enumerating absent pairs.
 * Output preserves `model_inferred` and makes no claim of test execution or
 * suite selection.
 */
export function buildTestpilotMinimumLossPairs(
  input: MinimumLossPairsInput,
): MinimumLossPairsProjection {
  const unique = buildTestpilotUniqueLineCoverage(input);

  const pairMap = new Map<string, PairAccumulator>();
  let emittedPairRanges = 0;
  let pairOnlyLinesTotal = 0;
  let threeOrMoreContributorLinesTotal = 0;

  const files: MinimumLossPairsFileProjection[] = unique.files.map((file) => {
    const pairOnlyRanges: PairCoveredRange[] = [];
    let threeOrMoreContributorLineCount = 0;

    for (const shared of file.sharedRanges) {
      const length = shared.end - shared.start + 1;
      if (shared.testIds.length === 2) {
        const rawA = shared.testIds[0]!;
        const rawB = shared.testIds[1]!;
        if (rawA === rawB) throw new NormalizationError('invalid_input');
        const testIds: readonly [string, string] =
          compare(rawA, rawB) < 0 ? Object.freeze([rawA, rawB]) : Object.freeze([rawB, rawA]);

        emittedPairRanges++;
        if (emittedPairRanges > MINIMUM_LOSS_PAIRS_MAX_RANGES)
          throw new NormalizationError('size_limit');

        const frozenRange: LineRange = Object.freeze({ start: shared.start, end: shared.end });
        pairOnlyRanges.push(
          Object.freeze({ start: frozenRange.start, end: frozenRange.end, testIds }),
        );
        pairOnlyLinesTotal += length;

        const pairKey = `${testIds[0]}\0${testIds[1]}`;
        let accumulator = pairMap.get(pairKey);
        if (!accumulator) {
          if (pairMap.size >= MINIMUM_LOSS_PAIRS_MAX_OBSERVED_PAIRS)
            throw new NormalizationError('size_limit');
          accumulator = { testIds, files: new Map() };
          pairMap.set(pairKey, accumulator);
        }
        let fileRanges = accumulator.files.get(file.path);
        if (!fileRanges) {
          fileRanges = [];
          accumulator.files.set(file.path, fileRanges);
        }
        fileRanges.push(frozenRange);
      } else if (shared.testIds.length >= 3) {
        threeOrMoreContributorLineCount += length;
        threeOrMoreContributorLinesTotal += length;
      }
    }

    return Object.freeze({
      path: file.path,
      changedLineCount: file.changedLineCount,
      singleTestRanges: file.exclusiveRanges,
      pairOnlyRanges: Object.freeze(pairOnlyRanges),
      threeOrMoreContributorLineCount,
      noHitRanges: file.noHitRanges,
    });
  });

  const byPair: MinimumLossPairProjection[] = [...pairMap.values()]
    .sort((a, b) => compare(a.testIds[0], b.testIds[0]) || compare(a.testIds[1], b.testIds[1]))
    .map((entry) => {
      const pairFiles: MinimumLossPairFileRanges[] = [...entry.files.entries()]
        .sort(([a], [b]) => compare(a, b))
        .map(([path, rawRanges]) => {
          const ranges = Object.freeze(rawRanges);
          return Object.freeze({
            path,
            ranges,
            lineCount: countLines(ranges),
          });
        });
      const lineCount = pairFiles.reduce((sum, file) => sum + file.lineCount, 0);
      return Object.freeze({
        testIds: entry.testIds,
        lineCount,
        files: Object.freeze(pairFiles),
      });
    });

  return Object.freeze({
    binding: unique.binding,
    evidenceLevel: 'model_inferred',
    executionClaimed: false,
    suiteSelectionClaimed: false,
    exclusivityClaimed: true,
    inventoryTestIds: unique.inventoryTestIds,
    summary: Object.freeze({
      changedLines: unique.summary.changedLines,
      coveredLines: unique.summary.coveredLines,
      singleTestLines: unique.summary.exclusiveLines,
      pairOnlyLines: pairOnlyLinesTotal,
      threeOrMoreContributorLines: threeOrMoreContributorLinesTotal,
      noHitLines: unique.summary.noHitLines,
      observedPairCount: byPair.length,
    }),
    singleTestExposure: unique.byTest,
    files: Object.freeze(files),
    byPair: Object.freeze(byPair),
  });
}
