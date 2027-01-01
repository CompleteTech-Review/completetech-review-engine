import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  reviewQueueMessageSize,
  type QueueMessageSizeInput,
  type QueueMessageSizeObservation as Observation,
} from '../src/queue-message-size-review.js';

interface Case {
  id: string;
  classification: 'regression' | 'clean' | 'uncertain';
  input: QueueMessageSizeInput;
  expectedObservations: Observation[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/queue-payload-boundaries-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { version: number; cases: Case[] };

function caseById(id: string) {
  const item = corpus.cases.find((item) => item.id === id);
  if (!item) throw new Error(`Missing case ${id}`);
  return item;
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const unmatched = [...expected];
  let extras = 0;
  for (const observation of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index === -1) extras++;
    else unmatched.splice(index, 1);
  }
  return { matches: actual.length - extras, extras, misses: unmatched.length };
}

describe('queue payload boundaries corpus v1', () => {
  it('keeps the versioned regressions, clean controls and uncertain cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'broker-one-byte-over',
      'consumer-one-byte-over',
      'converted-equality',
      'different-representation',
      'independent-consumers',
      'overhead-equality',
      'same-name-other-scope',
      'unknown-declarations',
    ]);
  });

  it('changes only one limit at a time from an exact 1 MiB fit', () => {
    const brokerFit = { value: 1024, unit: 'KiB' };
    const consumerFit = { value: 1048576, unit: 'bytes' };
    const oneByteShort = { value: 1048575, unit: 'bytes' };
    for (const [id, broker, consumer] of [
      ['converted-equality', brokerFit, consumerFit],
      ['broker-one-byte-over', oneByteShort, consumerFit],
      ['consumer-one-byte-over', brokerFit, oneByteShort],
    ] as const) {
      const { producer, queues, consumers } = caseById(id).input;
      expect(producer.maximum).toEqual({ value: 1, unit: 'MiB' });
      expect(queues.map((stage) => stage.maximum)).toEqual([broker]);
      expect(consumers.map((stage) => stage.maximum)).toEqual([consumer]);
      for (const stage of [...queues, ...consumers]) {
        expect(stage.overhead).toEqual({ kind: 'known', value: 0, unit: 'bytes' });
      }
    }
  });

  it.each(corpus.cases)('$id retains exact evidence for every affected stage', (item) => {
    const { observations } = reviewQueueMessageSize(item.input);
    expect(observations).toStrictEqual(item.expectedObservations);
    if (item.classification === 'clean') {
      expect(observations).toStrictEqual([]);
      return;
    }
    expect(observations.length).toBeGreaterThan(0);
    for (const observation of observations) {
      expect(observation.code).toBe(
        item.classification === 'uncertain' ? 'unresolved' : 'producer-size-exceeds-limit',
      );
    }
  });

  it('scores constrained stages once per case, including any extras on clean controls', () => {
    let matches = 0;
    let extras = 0;
    let misses = 0;
    let clean = 0;
    let regressions = 0;
    let uncertain = 0;
    for (const item of corpus.cases) {
      if (item.classification === 'uncertain') {
        uncertain++;
        continue;
      }
      if (item.classification === 'clean') clean++;
      else regressions++;
      const result = score(
        reviewQueueMessageSize(item.input).observations,
        item.expectedObservations,
      );
      matches += result.matches;
      extras += result.extras;
      misses += result.misses;
    }
    const precision = matches / (matches + extras);
    const recall = matches / (matches + misses);
    const summary = { regressions, clean, uncertain, matches, extras, misses, precision, recall };
    console.info('Queue payload boundaries v1', summary);
    expect(summary).toEqual({
      regressions: 4,
      clean: 2,
      uncertain: 2,
      matches: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a nearby source line or stale revision as both a miss and an extra', () => {
    const item = caseById('consumer-one-byte-over');
    const { observations } = reviewQueueMessageSize(item.input);
    const label = item.expectedObservations[0]!;
    for (const wrong of [
      { ...label, line: 25 },
      { ...label, revision: 'orders-v2' },
    ]) {
      expect(score(observations, [wrong])).toEqual({ matches: 0, extras: 1, misses: 1 });
    }
  });

  it('counts duplicate observations and findings on clean controls as extras', () => {
    const item = caseById('broker-one-byte-over');
    const { observations } = reviewQueueMessageSize(item.input);
    expect(score(observations, caseById('converted-equality').expectedObservations)).toEqual({
      matches: 0,
      extras: 1,
      misses: 0,
    });
    expect(score([...observations, ...observations], item.expectedObservations)).toEqual({
      matches: 1,
      extras: 1,
      misses: 0,
    });
  });
});
