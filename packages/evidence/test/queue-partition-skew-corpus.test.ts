import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewQueueConsumerPartitionFit } from '../src/queue-consumer-partition-fit.js';

type Outcome =
  | 'empty-queue'
  | 'age-unknown'
  | 'capacity-missing'
  | 'already-expired'
  | 'within-retention'
  | 'projected-shortfall';
type Case = {
  id: string;
  inventory: 'complete' | 'partial';
  aggregate: { backlog: number; age: number | 'unknown'; capacity: number | null };
  partitions: { id: string; backlog: number; age: number | 'unknown'; capacity: number | null }[];
  expected: {
    partitionOutcomes: Record<string, Outcome>;
    shortfallPartitionIds: string[];
    concealedShortfall: boolean;
  };
};
type Diagnostic = { key: string; code: Outcome };
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const requiredCases = [
  'hidden-two-slow-partitions',
  'balanced-same-total-load',
  'exact-lifetime-equality',
  'visible-aggregate-shortfall',
  'expired-partition',
  'incomplete-inventory',
  'unknown-age',
  'unknown-capacity',
];
const corpusPath = new URL(
  '../../../fixtures/evaluation/queue-partition-skew-corpus-v1/corpus.json',
  import.meta.url,
);

function score(expected: Diagnostic[], actual: Diagnostic[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => label.key === observation.key && label.code === observation.code,
    );
    if (index === -1) falsePositives++;
    else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses),
  };
}

function toInput(entry: Case, reverse = false) {
  const partitionRows = reverse ? [...entry.partitions].reverse() : entry.partitions;
  const convert = (row: Case['aggregate']) => ({
    snapshot: {
      queue: { scope: 'billing', name: 'invoices' },
      revision: 'queue@head02',
      location: { file: 'queues.yaml', line: 12 },
      retentionMilliseconds: 10_000,
      oldestAge:
        row.age === 'unknown' ? { kind: 'unknown' } : { kind: 'known', milliseconds: row.age },
      backlogMessages: row.backlog,
    },
    capacity: {
      queue: { scope: 'billing', name: 'invoices' },
      revision: 'queue@head02',
      netDrainThroughput:
        row.capacity === null
          ? { kind: 'missing' }
          : { kind: 'known', messagesPerSecond: row.capacity },
    },
  });
  return {
    aggregate: convert(entry.aggregate),
    inventory: entry.inventory,
    partitions: partitionRows.map((row) => ({ id: row.id, ...convert(row) })),
  };
}

function evaluate(cases: Case[]) {
  const ids = cases.map(({ id }) => id);
  if (
    new Set(ids).size !== ids.length ||
    ids.length !== requiredCases.length ||
    requiredCases.some((id) => !ids.includes(id))
  ) {
    throw new Error('Corpus case coverage is missing, duplicated, or unexpected');
  }
  const resultRows = cases.map((entry) => ({
    entry,
    result: reviewQueueConsumerPartitionFit(toInput(entry)),
  }));
  const expected: Diagnostic[] = [];
  const actual: Diagnostic[] = [];
  const indicator = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const { entry, result } of resultRows) {
    const expectedPartitionIds = Object.keys(entry.expected.partitionOutcomes).sort();
    if (
      expectedPartitionIds.join('\0') !==
      entry.partitions
        .map(({ id }) => id)
        .sort()
        .join('\0')
    ) {
      throw new Error(`Invalid independent labels for ${entry.id}`);
    }
    for (const [id, code] of Object.entries(entry.expected.partitionOutcomes)) {
      expected.push({ key: `${entry.id}:${id}`, code });
    }
    for (const { id, observation } of result.partitions) {
      actual.push({ key: `${entry.id}:${id}`, code: observation.code });
    }
    if (result.concealedShortfall === entry.expected.concealedShortfall) {
      if (result.concealedShortfall) indicator.tp++;
      else indicator.tn++;
    } else if (result.concealedShortfall) indicator.fp++;
    else indicator.fn++;
  }
  const categories = (kind: 'shortfall' | 'clean' | 'inconclusive') => {
    const matches = (code: Outcome) =>
      kind === 'shortfall'
        ? code === 'projected-shortfall'
        : kind === 'clean'
          ? code === 'within-retention' || code === 'empty-queue'
          : code === 'age-unknown' || code === 'capacity-missing' || code === 'already-expired';
    const expectedCases = resultRows.flatMap(({ entry }) =>
      Object.entries(entry.expected.partitionOutcomes)
        .filter(([, code]) => matches(code))
        .map(([id, code]) => ({ key: `${entry.id}:${id}`, code })),
    );
    const actualCases = resultRows.flatMap(({ entry, result }) =>
      result.partitions
        .filter(({ observation }) => matches(observation.code))
        .map(({ id, observation }) => ({ key: `${entry.id}:${id}`, code: observation.code })),
    );
    return score(expectedCases, actualCases);
  };
  return {
    shortfall: categories('shortfall'),
    clean: categories('clean'),
    inconclusive: categories('inconclusive'),
    concealedShortfall: indicator,
    expected,
    actual,
    resultRows,
  };
}

const cases = JSON.parse(readFileSync(corpusPath, 'utf8')) as Case[];
describe('ScaleArchitect queue partition skew corpus v1', () => {
  it('replays the evidence helper against independently labeled, complete cases', () => {
    const evaluated = evaluate(cases);
    console.info(
      'Queue partition skew local scores:',
      JSON.stringify({
        shortfall: evaluated.shortfall,
        clean: evaluated.clean,
        inconclusive: evaluated.inconclusive,
        concealedShortfall: evaluated.concealedShortfall,
      }),
    );
    for (const group of [evaluated.shortfall, evaluated.clean, evaluated.inconclusive]) {
      expect(group.falsePositives).toBe(0);
      expect(group.misses).toBe(0);
      expect(group.truePositives).toBeGreaterThan(0);
    }
    expect(evaluated.concealedShortfall).toEqual({ tp: 1, fp: 0, fn: 0, tn: 7 });
    for (const { entry, result } of evaluated.resultRows) {
      expect(result.shortfallPartitionIds).toEqual(entry.expected.shortfallPartitionIds);
      expect(result.concealedShortfall).toBe(entry.expected.concealedShortfall);
      expect(result.evidenceLevel).toBe('model_inferred');
    }
  });

  it('fails a wrong label and returns identical output when partition rows are shuffled', () => {
    const changed = structuredClone(cases);
    changed[0]!.expected.partitionOutcomes['b-slow'] = 'within-retention';
    const changedEvaluation = evaluate(changed);
    expect(score(changedEvaluation.expected, changedEvaluation.actual)).toMatchObject({
      falsePositives: 1,
      misses: 1,
    });
    for (const entry of cases) {
      expect(reviewQueueConsumerPartitionFit(toInput(entry, true))).toEqual(
        reviewQueueConsumerPartitionFit(toInput(entry)),
      );
    }
  });
});
