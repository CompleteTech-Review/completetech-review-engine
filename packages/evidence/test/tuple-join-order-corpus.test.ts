import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLogConsumerTupleOrder,
  LOG_CONSUMER_TUPLE_ORDER_VERSION,
  type LogConsumerTupleOrderDiagnostic,
  type LogConsumerTupleOrderInput,
} from '../src/log-consumer-tuple-order.js';

type Finding = Extract<LogConsumerTupleOrderDiagnostic, { code: 'field-order-changed' }>;
type CorpusCase = {
  id: string;
  input: LogConsumerTupleOrderInput;
} & (
  | { category: 'scored'; expected: Finding[] }
  | { category: 'inconclusive'; expected: [{ code: 'inconclusive' }] }
  | { category: 'rejected'; expectedError: string }
);

const corpusPath = new URL(
  '../../../fixtures/evaluation/tuple-join-order-corpus-v1/corpus.json',
  import.meta.url,
);
const expectedIds = [
  'worker-reordered',
  'gateway-and-worker-reordered',
  'matching-reorder',
  'unrelated-optional-field-moved',
  'preexisting-mismatch',
  'other-event-version-reordered',
  'incomplete-head',
  'duplicate-consumer-rejected',
];

function loadCorpus() {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.sort()).toEqual([...expectedIds].sort());
  return corpus.cases;
}

function positionsOf(diagnostics: readonly LogConsumerTupleOrderDiagnostic[]) {
  return diagnostics.flatMap((diagnostic) => {
    if (diagnostic.code !== 'field-order-changed')
      throw new Error('Expected a complete comparison');
    const { positions, ...join } = diagnostic;
    return positions.map((position) => ({ ...join, ...position }));
  });
}

function score<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = [...expected];
  for (const item of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function summarize(scores: ReturnType<typeof score>[]) {
  const truePositives = scores.reduce((sum, item) => sum + item.truePositives, 0);
  const extras = scores.reduce((sum, item) => sum + item.extras, 0);
  const misses = scores.reduce((sum, item) => sum + item.misses, 0);
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives / (truePositives + extras),
    recall: truePositives / (truePositives + misses),
  };
}

describe('SignalWatch tuple join order corpus v1', () => {
  it('scores consumers and individual positions within each complete revision pair', () => {
    const consumers = [];
    const positions = [];
    let inconclusive = 0;
    let rejected = 0;
    for (const item of loadCorpus()) {
      const snapshot = structuredClone(item.input);
      if (item.category === 'rejected') {
        expect(item.expectedError).toBe('invalid input');
        expect(() => compareLogConsumerTupleOrder(item.input), item.id).toThrow(item.expectedError);
        expect(item.input).toEqual(snapshot);
        rejected++;
        continue;
      }

      const result = compareLogConsumerTupleOrder(item.input);
      expect(item.input, item.id).toEqual(snapshot);
      expect(result, item.id).toMatchObject({
        validatorVersion: LOG_CONSUMER_TUPLE_ORDER_VERSION,
        beforeVersion: item.input.before.contract.version,
        afterVersion: item.input.after.contract.version,
        evidenceCeiling: 'static_tool',
      });
      if (item.category === 'inconclusive') {
        expect(result.status, item.id).toBe('inconclusive');
        expect(item.expected).toEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, item.id).toEqual(item.expected);
        inconclusive++;
        continue;
      }

      expect(result.status, item.id).toBe('complete');
      const byConsumer = score(item.expected, result.diagnostics);
      const byPosition = score(positionsOf(item.expected), positionsOf(result.diagnostics));
      expect(byConsumer, item.id).toMatchObject({ extras: 0, misses: 0 });
      expect(byPosition, item.id).toMatchObject({ extras: 0, misses: 0 });
      consumers.push(byConsumer);
      positions.push(byPosition);
    }

    expect(consumers).toHaveLength(6);
    expect(summarize(consumers)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(summarize(positions)).toEqual({
      truePositives: 10,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(inconclusive).toBe(1);
    expect(rejected).toBe(1);
  });

  it('preserves diagnostics when producer, event and consumer lists are reversed', () => {
    function reverseInventory(inventory: LogConsumerTupleOrderInput['before']) {
      const producers = [...inventory.contract.producers].reverse().map((producer) => ({
        ...producer,
        events: [...producer.events].reverse(),
      }));
      return { ...inventory, contract: { ...inventory.contract, producers } };
    }
    for (const item of loadCorpus()) {
      if (item.category !== 'scored') continue;
      const { before, after, consumers } = item.input;
      const reordered = compareLogConsumerTupleOrder({
        before: reverseInventory(before),
        after: reverseInventory(after),
        consumers: [...consumers].reverse(),
      });
      expect(reordered, item.id).toEqual(compareLogConsumerTupleOrder(item.input));
    }
  });

  it('counts a wrong consumer, position or changed-side coordinate as a miss and an extra', () => {
    const item = loadCorpus().find(({ id }) => id === 'worker-reordered')!;
    if (item.category !== 'scored') throw new Error('Expected a scored case');
    const actual = positionsOf(compareLogConsumerTupleOrder(item.input).diagnostics);
    const expected = positionsOf(item.expected);
    const label = expected.find(({ consumerId }) => consumerId === 'latency')!;
    const { right } = label;
    for (const changed of [
      { ...label, consumerId: 'routing' },
      { ...label, position: label.position + 1 },
      {
        ...label,
        right: { ...right, location: { ...right.location, line: right.location.line + 1 } },
      },
    ]) {
      const altered = expected.map((entry) => (entry === label ? changed : entry));
      expect(score(altered, actual)).toEqual({ truePositives: 5, extras: 1, misses: 1 });
    }
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      truePositives: 6,
      extras: 1,
      misses: 0,
    });
  });
});
