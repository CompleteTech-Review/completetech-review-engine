import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChangedFile, LineRange } from '../src/changed-lines.js';
import type { CoverageFormat } from '../src/coverage.js';
import type { TrustedToolProvenance } from '../src/sarif.js';
import type { LineMapBinding } from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  type ExpectedTestShard,
  type MissingTestShard,
  type ShardMapSummary,
  type ShardedMappedFile,
  type TestCoverageShard,
  type TestShardStatus,
  type TestpilotShardLineMap,
} from '../src/testpilot-report-shards.js';

type CorpusShard = {
  id: string;
  testId: string;
  executionId: string;
  shardId: string;
  format: CoverageFormat;
  content: string;
};

type ExpectedPrefix = {
  id: string;
  deliveredShardIds: string[];
  complete: boolean;
  summary: ShardMapSummary;
  missing: MissingTestShard[];
  tests: TestShardStatus[];
  files: ShardedMappedFile[];
};

type CompleteLabel =
  | {
      kind: 'aggregate-completeness';
      prefixId: string;
      complete: boolean;
      coveredLines: number;
      receivedShards: number;
      missingShards: number;
    }
  | {
      kind: 'covered-range';
      prefixId: string;
      path: string;
      start: number;
      end: number;
      testIds: string[];
    }
  | {
      kind: 'test-file-status';
      prefixId: string;
      path: string;
      testId: string;
      executionId: string;
      complete: boolean;
      reported: boolean;
      uncovered: LineRange[];
      notInstrumented: LineRange[];
    };

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  scope: string;
  binding: LineMapBinding;
  provenance: TrustedToolProvenance;
  changedFiles: ChangedFile[];
  expectedInventory: ExpectedTestShard[];
  shards: CorpusShard[];
  arrivalOrders: {
    successive: string[];
    alternatives: string[][];
  };
  unavailableCases: {
    absentFiles: string[];
    uninstrumentedFiles: string[];
    missingFinalShards: MissingTestShard[];
  };
  prefixes: ExpectedPrefix[];
  handLabels: {
    completeIdentities: CompleteLabel[];
    unavailableCount: number;
  };
};

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/sharded-coverage-completion-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('sharded-coverage-completion-corpus-v1');
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no network/i);
  expect(corpus.scope).toMatch(/no passing-test inference/i);
  return corpus;
}

function toCoverageShard(corpus: Corpus, entry: CorpusShard): TestCoverageShard {
  return {
    binding: corpus.binding,
    testId: entry.testId,
    executionId: entry.executionId,
    shardId: entry.shardId,
    attribution: 'per-test',
    format: entry.format,
    provenance: corpus.provenance,
    bytes: Buffer.from(entry.content, 'utf8'),
  };
}

function replayShards(corpus: Corpus, shardIds: readonly string[]): TestpilotShardLineMap {
  const byId = new Map(corpus.shards.map((shard) => [shard.id, shard]));
  const delivered = shardIds.map((id) => {
    const entry = byId.get(id);
    if (!entry) throw new Error(`Unknown shard id: ${id}`);
    return toCoverageShard(corpus, entry);
  });
  return composeTestpilotReportShards(
    corpus.binding,
    corpus.changedFiles,
    corpus.expectedInventory,
    delivered,
  );
}

function labelIdentity(label: CompleteLabel): string {
  switch (label.kind) {
    case 'aggregate-completeness':
      return JSON.stringify([
        label.kind,
        label.prefixId,
        label.complete,
        label.coveredLines,
        label.receivedShards,
        label.missingShards,
      ]);
    case 'covered-range':
      return JSON.stringify([
        label.kind,
        label.prefixId,
        label.path,
        label.start,
        label.end,
        [...label.testIds],
      ]);
    case 'test-file-status':
      return JSON.stringify([
        label.kind,
        label.prefixId,
        label.path,
        label.testId,
        label.executionId,
        label.complete,
        label.reported,
        label.uncovered.map((range) => [range.start, range.end]),
        label.notInstrumented.map((range) => [range.start, range.end]),
      ]);
  }
}

function extractCompleteIdentities(
  corpus: Corpus,
  mapsByPrefix: ReadonlyMap<string, TestpilotShardLineMap>,
): CompleteLabel[] {
  const unavailablePaths = new Set([
    ...corpus.unavailableCases.absentFiles,
    ...corpus.unavailableCases.uninstrumentedFiles,
  ]);
  const extracted: CompleteLabel[] = [];
  for (const prefix of corpus.prefixes) {
    const result = mapsByPrefix.get(prefix.id)!;
    extracted.push({
      kind: 'aggregate-completeness',
      prefixId: prefix.id,
      complete: result.complete,
      coveredLines: result.summary.coveredLines,
      receivedShards: result.summary.receivedShards,
      missingShards: result.summary.missingShards,
    });
    for (const file of result.files) {
      if (unavailablePaths.has(file.path)) continue;
      for (const range of file.covered) {
        extracted.push({
          kind: 'covered-range',
          prefixId: prefix.id,
          path: file.path,
          start: range.start,
          end: range.end,
          testIds: [...range.testIds],
        });
      }
      for (const testStatus of file.tests) {
        if (!testStatus.reported) continue;
        extracted.push({
          kind: 'test-file-status',
          prefixId: prefix.id,
          path: file.path,
          testId: testStatus.testId,
          executionId: testStatus.executionId,
          complete: testStatus.complete,
          reported: testStatus.reported,
          uncovered: [...testStatus.uncovered],
          notInstrumented: [...testStatus.notInstrumented],
        });
      }
    }
  }
  return extracted;
}

function scoreOneToOne(
  expected: readonly CompleteLabel[],
  actual: readonly CompleteLabel[],
): Score {
  const remaining = expected.map(labelIdentity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(labelIdentity(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('sharded coverage completion corpus v1', () => {
  it('asserts exact per-test ranges, missing identities and aggregate completeness at each prefix', () => {
    const corpus = loadCorpus();
    for (const prefix of corpus.prefixes) {
      const actual = replayShards(corpus, prefix.deliveredShardIds);
      expect(actual.binding).toEqual(corpus.binding);
      expect(actual.complete).toBe(prefix.complete);
      expect(actual.summary).toEqual(prefix.summary);
      expect(actual.missing).toEqual(prefix.missing);
      expect(actual.tests).toEqual(prefix.tests);
      expect(actual.files).toEqual(prefix.files);
    }

    const finalPrefix = corpus.prefixes[corpus.prefixes.length - 1]!;
    const finalMap = replayShards(corpus, finalPrefix.deliveredShardIds);
    const checkoutFile = finalMap.files.find((file) => file.path === 'src/checkout.ts')!;
    const coveredLines = checkoutFile.covered.flatMap((range) =>
      Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start + i),
    );
    expect(coveredLines).toEqual([10, 11, 12, 13, 14, 15]);
    expect(finalMap.complete).toBe(false);
    expect(finalMap.missing).toEqual(corpus.unavailableCases.missingFinalShards);
    expect(JSON.stringify(finalMap)).not.toMatch(/passed|passing/i);
  });

  it('produces identical final maps across alternative arrival orders and duplicate deliveries', () => {
    const corpus = loadCorpus();
    const baseline = replayShards(corpus, corpus.arrivalOrders.successive);

    for (const order of corpus.arrivalOrders.alternatives) {
      const replayed = replayShards(corpus, order);
      expect(replayed).toEqual(baseline);
    }

    const duplicated = [
      ...corpus.arrivalOrders.successive,
      corpus.arrivalOrders.successive[0]!,
      corpus.arrivalOrders.successive[1]!,
    ];
    expect(replayShards(corpus, duplicated)).toEqual(baseline);
  });

  it('scores hand-labeled complete identities one to one separately from unavailable cases', () => {
    const corpus = loadCorpus();
    const mapsByPrefix = new Map(
      corpus.prefixes.map((prefix) => [prefix.id, replayShards(corpus, prefix.deliveredShardIds)]),
    );
    const actual = extractCompleteIdentities(corpus, mapsByPrefix);
    const score = scoreOneToOne(corpus.handLabels.completeIdentities, actual);

    expect(score).toEqual({
      truePositives: corpus.handLabels.completeIdentities.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const unavailableCount =
      corpus.unavailableCases.absentFiles.length +
      corpus.unavailableCases.uninstrumentedFiles.length +
      corpus.unavailableCases.missingFinalShards.length;
    expect(unavailableCount).toBe(corpus.handLabels.unavailableCount);

    const finalMap = mapsByPrefix.get(corpus.prefixes[corpus.prefixes.length - 1]!.id)!;
    for (const absentPath of corpus.unavailableCases.absentFiles) {
      const file = finalMap.files.find((entry) => entry.path === absentPath)!;
      expect(file.covered).toEqual([]);
      expect(file.tests.every((entry) => !entry.reported)).toBe(true);
    }
    for (const uninstrumentedPath of corpus.unavailableCases.uninstrumentedFiles) {
      const file = finalMap.files.find((entry) => entry.path === uninstrumentedPath)!;
      expect(file.covered).toEqual([]);
      expect(file.tests.every((entry) => entry.reported && entry.notInstrumented.length > 0)).toBe(
        true,
      );
    }
  });

  it('detects a corrupted hand label as one miss and one extra', () => {
    const corpus = loadCorpus();
    const mapsByPrefix = new Map(
      corpus.prefixes.map((prefix) => [prefix.id, replayShards(corpus, prefix.deliveredShardIds)]),
    );
    const actual = extractCompleteIdentities(corpus, mapsByPrefix);
    const corrupted = corpus.handLabels.completeIdentities.map((label, index) =>
      index === 4 && label.kind === 'covered-range'
        ? { ...label, testIds: ['forged-test'] }
        : label,
    );

    const score = scoreOneToOne(corrupted, actual);
    expect(score).toMatchObject({
      truePositives: corpus.handLabels.completeIdentities.length - 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(score.precision).toBeLessThan(1);
    expect(score.recall).toBeLessThan(1);
  });
});
