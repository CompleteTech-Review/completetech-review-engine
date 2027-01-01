import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION,
  compareLogConsumerFieldAlternatives,
  type LogConsumerFieldAlternativesDiagnostic,
  type LogConsumerFieldAlternativeConsumer,
  type LogConsumerFieldAlternativeInventory,
} from '../src/log-consumer-field-alternatives.js';

type Label = Extract<LogConsumerFieldAlternativesDiagnostic, { consumerId: string }>;
type Step = {
  id: string;
  before: LogConsumerFieldAlternativeInventory;
  after: LogConsumerFieldAlternativeInventory;
  consumerIds: string[];
  labels: Label[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  consumers: LogConsumerFieldAlternativeConsumer[];
  steps: Step[];
  unavailableCases: Array<
    Pick<Step, 'id' | 'before' | 'after' | 'consumerIds'> & { reason: string }
  >;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/log-alternative-rollout-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function identity(item: Label): string {
  return JSON.stringify([
    item.code,
    item.consumerId,
    item.schemaVersion,
    item.groupId,
    item.event,
    item.state,
  ]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

function loadCorpus(): Corpus {
  const value = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(value.schemaVersion).toBe(1);
  expect(value.corpusId).toBe('log-alternative-rollout-corpus-v1');
  expect(value.checkerVersion).toBe(LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION);
  expect(value.steps.map(({ id }) => id)).toEqual([
    'dual-write',
    'replacement-only',
    'optional-replacement',
    'wrong-primitive',
    'incompatible-nullability',
    'missing-event',
  ]);
  expect(value.unavailableCases.map(({ id }) => id)).toEqual(['partial-after-inventory']);
  return value;
}

function consumersFor(value: Corpus, ids: readonly string[]) {
  const consumers = value.consumers.filter(({ id }) => ids.includes(id));
  expect(consumers.map(({ id }) => id)).toEqual(ids);
  return consumers;
}

describe('log alternative rollout corpus v1', () => {
  it('replays each successive inventory against independently authored exact identities', () => {
    const value = loadCorpus();
    for (const step of value.steps) {
      const result = compareLogConsumerFieldAlternatives({
        before: step.before,
        after: step.after,
        consumers: consumersFor(value, step.consumerIds),
      });
      expect(result.status, step.id).toBe('complete');
      expect(result.diagnostics, step.id).toEqual(step.labels);
    }

    const replacementOnly = value.steps.find(({ id }) => id === 'replacement-only');
    expect(replacementOnly?.labels.map(({ consumerId, state }) => [consumerId, state])).toEqual([
      ['old-reader', 'newly-incompatible'],
    ]);
  });

  it('scores complete labels one to one and detects a corrupted label as one extra and one miss', () => {
    const value = loadCorpus();
    const expected = value.steps.flatMap(({ labels }) => labels);
    const actual = value.steps.flatMap(
      (step) =>
        compareLogConsumerFieldAlternatives({
          before: step.before,
          after: step.after,
          consumers: consumersFor(value, step.consumerIds),
        }).diagnostics,
    );
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 17,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const corrupted = actual.map((item, index) =>
      index === 0 ? { ...item, state: 'existing-mismatch' as const } : item,
    );
    expect(scoreOneToOne(expected, corrupted)).toEqual({
      truePositives: 16,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 16 / 17,
      recall: 16 / 17,
    });
  });

  it('keeps partial inventories outside complete-case scoring', () => {
    const value = loadCorpus();
    for (const example of value.unavailableCases) {
      const result = compareLogConsumerFieldAlternatives({
        before: example.before,
        after: example.after,
        consumers: consumersFor(value, example.consumerIds),
      });
      expect(result.status, example.id).toBe('inconclusive');
      expect(result.diagnostics, example.id).toEqual([{ code: 'inconclusive' }]);
      expect(example.reason).toContain('partial');
    }
  });
});
