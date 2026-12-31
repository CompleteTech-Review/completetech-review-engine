import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import type { CoverageFormat } from '../src/coverage.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
  type TestpilotShardLineMap,
} from '../src/testpilot-report-shards.js';

type AttributionLabel = { path: string; line: number; testId: string };
type ShardFixture = {
  binding: LineMapBinding;
  testId: string;
  executionId: string;
  shardId: string;
  attribution: 'per-test';
  format: CoverageFormat;
  provenance: TrustedToolProvenance;
  content: string;
};
type ExpectedError = {
  name:
    | 'TestpilotShardConflictError'
    | 'TestpilotShardProvenanceMismatchError'
    | 'TestpilotBindingMismatchError';
  reason: string;
};
type CorpusCase = {
  id: string;
  binding: LineMapBinding;
  changedFiles: ChangedFile[];
  expectedInventory: ExpectedTestShard[];
  shards: ShardFixture[];
  outcome: 'accepted' | 'rejected';
  unavailable: boolean;
  expectedResult?: TestpilotShardLineMap;
  expectedError?: ExpectedError;
  expectedAttributions: AttributionLabel[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/testpilot-shard-conflict-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const ERROR_CLASSES = {
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  TestpilotBindingMismatchError,
} as const;

const attributionKey = (label: AttributionLabel) =>
  JSON.stringify([label.path, label.line, label.testId]);

function toShard(fixture: ShardFixture): TestCoverageShard {
  return {
    binding: fixture.binding,
    testId: fixture.testId,
    executionId: fixture.executionId,
    shardId: fixture.shardId,
    attribution: fixture.attribution,
    format: fixture.format,
    provenance: fixture.provenance,
    bytes: Buffer.from(fixture.content),
  };
}

function extractAttributions(result: TestpilotShardLineMap): AttributionLabel[] {
  const labels: AttributionLabel[] = [];
  for (const file of result.files) {
    for (const range of file.covered) {
      for (let line = range.start; line <= range.end; line++) {
        for (const testId of range.testIds) {
          labels.push({ path: file.path, line, testId });
        }
      }
    }
  }
  return labels;
}

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function replay(item: CorpusCase, order: 'forward' | 'reversed'): TestpilotShardLineMap {
  const changedFiles = order === 'forward' ? item.changedFiles : [...item.changedFiles].reverse();
  const expectedInventory =
    order === 'forward' ? item.expectedInventory : [...item.expectedInventory].reverse();
  const shards = (order === 'forward' ? item.shards : [...item.shards].reverse()).map(toShard);
  return composeTestpilotReportShards(item.binding, changedFiles, expectedInventory, shards);
}

describe('testpilot shard conflict corpus v1', () => {
  it('replays all cases in both orders with exact outcomes, attributions, and rejection categories', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'coinciding-shard-names-across-tests',
        'conflict-different-bytes-inflating-union',
        'conflict-different-execution',
        'conflict-different-head-binding',
        'conflict-different-provenance',
        'conflict-different-repository-binding',
        'identical-retransmission',
        'missing-sibling-shard',
      ].sort(),
    );

    const expectedAttributions: string[] = [];
    const observedAttributions: string[] = [];
    let unavailableCases = 0;
    let rejectedCases = 0;

    for (const item of corpus.cases) {
      if (item.outcome === 'rejected') {
        expect(item.expectedError, item.id).toBeDefined();
        expect(item.unavailable, item.id).toBe(false);
        expect(item.expectedAttributions, item.id).toEqual([]);
        const ErrorClass = ERROR_CLASSES[item.expectedError!.name];
        for (const order of ['forward', 'reversed'] as const) {
          let thrown: unknown;
          try {
            replay(item, order);
          } catch (error) {
            thrown = error;
          }
          expect(thrown, `${item.id} (${order})`).toBeInstanceOf(ErrorClass);
          expect(thrown, `${item.id} (${order})`).toBeInstanceOf(NormalizationError);
          expect((thrown as NormalizationError).name, `${item.id} (${order})`).toBe(
            item.expectedError!.name,
          );
          expect((thrown as NormalizationError).reason, `${item.id} (${order})`).toBe(
            item.expectedError!.reason,
          );
        }
        rejectedCases++;
        continue;
      }

      expect(item.expectedResult, item.id).toBeDefined();
      const forward = replay(item, 'forward');
      const reversed = replay(item, 'reversed');
      expect(forward, `${item.id} (forward)`).toEqual(item.expectedResult);
      expect(reversed, `${item.id} (reversed)`).toEqual(forward);

      if (item.unavailable) {
        unavailableCases++;
        expect(forward.complete, item.id).toBe(false);
        expect(item.expectedAttributions, item.id).toEqual([]);
        continue;
      }

      expect(forward.complete, item.id).toBe(true);
      const independentlyAuthored = item.expectedAttributions.map(attributionKey);
      const observed = extractAttributions(forward).map(attributionKey);
      expect(observed, `${item.id}: line attributions`).toEqual(independentlyAuthored);
      expectedAttributions.push(...independentlyAuthored);
      observedAttributions.push(...observed);
    }

    const metrics = score(expectedAttributions, observedAttributions);
    console.info('TestPilot shard conflict corpus complete-attribution scores', {
      ...metrics,
      unavailableCases,
      rejectedCases,
    });
    expect(metrics).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(1);
    expect(rejectedCases).toBe(5);

    const deliberatelyWrongLabel = [...observedAttributions];
    deliberatelyWrongLabel[0] = attributionKey({
      path: 'src/calc.ts',
      line: 1,
      testId: 'wrong-test',
    });
    expect(score(expectedAttributions, deliberatelyWrongLabel)).toEqual({
      truePositives: 6,
      falsePositives: 1,
      misses: 1,
      precision: 6 / 7,
      recall: 6 / 7,
    });
  });
});
