import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLogFieldLengthCompatibility,
  type LogFieldLengthCompatibilityDiagnostic as Diagnostic,
  type LogFieldLengthConsumer,
  type LogFieldLengthEntry,
  type LogFieldLengthInventory,
} from '../src/log-field-length-compatibility.js';

interface Snapshot {
  producer: string;
  consumers: [string, string];
  complete: boolean;
  rejectedBy: string[] | null;
}

interface Comparison {
  before: string;
  after: string;
  outcome: 'mismatch' | 'clean' | 'unknown' | 'inconclusive';
  expected: Diagnostic[];
}

interface Corpus {
  version: number;
  event: string;
  fieldPath: string;
  producers: Record<string, LogFieldLengthEntry['producer']>;
  consumers: Record<string, LogFieldLengthConsumer>;
  snapshots: Record<string, Snapshot>;
  cases: Comparison[];
}

const path = new URL(
  '../../../fixtures/evaluation/log-length-rollout-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

function inventory(name: string): LogFieldLengthInventory {
  const snapshot = corpus.snapshots[name]!;
  return {
    complete: snapshot.complete,
    fields: [
      {
        event: corpus.event,
        fieldPath: corpus.fieldPath,
        producer: corpus.producers[snapshot.producer]!,
        consumers: snapshot.consumers.map((key) => corpus.consumers[key]!),
      },
    ],
  };
}

// Check each declared maximum independently, before aggregating to a field label.
function rejectedBy(input: LogFieldLengthInventory) {
  const { producer, consumers } = input.fields[0]!;
  if (!input.complete || producer.maxEmitted === undefined) return null;
  const rejected: string[] = [];
  for (const consumer of consumers) {
    if (consumer.unit !== producer.unit || consumer.maxAccepted === undefined) return null;
    if (producer.maxEmitted > consumer.maxAccepted) rejected.push(consumer.id);
  }
  return rejected.sort();
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let extras = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(diagnostic, label));
    if (index === -1) extras++;
    else remaining.splice(index, 1);
  }
  return { truePositives: actual.length - extras, extras, misses: remaining.length };
}

describe('SignalWatch log length rollout corpus v1', () => {
  it('pins both orders, the intermediate handoff and the direct final comparison', () => {
    expect(corpus.version).toBe(1);
    const { base, producerFirst, consumersFirst, final } = corpus.snapshots;
    expect(producerFirst).toMatchObject({ producer: final!.producer, consumers: base!.consumers });
    expect(consumersFirst).toMatchObject({ producer: base!.producer, consumers: final!.consumers });
    expect(corpus.cases.map(({ before, after }) => [before, after])).toEqual([
      ['base', 'producerFirst'],
      ['producerFirst', 'final'],
      ['base', 'consumersFirst'],
      ['consumersFirst', 'final'],
      ['base', 'final'],
      ['producerFirst', 'indexUpdated'],
      ['indexUpdated', 'final'],
      ['final', 'indexUpdated'],
      ['base', 'priorMismatch'],
      ['priorMismatch', 'producerFirst'],
      ['base', 'missingBound'],
      ['base', 'differentUnit'],
      ['base', 'partial'],
    ]);
  });

  it('checks the hand labels against both independent consumer limits', () => {
    for (const [name, snapshot] of Object.entries(corpus.snapshots)) {
      const input = inventory(name);
      expect(input.fields[0]!.consumers.map(({ id }) => id).sort(), name).toEqual([
        'archive',
        'index',
      ]);
      expect(rejectedBy(input), name).toEqual(snapshot.rejectedBy);
    }
    for (const { before, after, expected, outcome } of corpus.cases) {
      const prior = rejectedBy(inventory(before));
      const next = rejectedBy(inventory(after));
      const id = `${before} -> ${after}`;
      if (!corpus.snapshots[before]!.complete || !corpus.snapshots[after]!.complete) {
        expect(outcome, id).toBe('inconclusive');
        expect(expected, id).toEqual([{ code: 'inconclusive' }]);
      } else if (prior === null || next === null) {
        expect(outcome, id).toBe('unknown');
        expect(expected, id).toEqual([]);
      } else if (next.length === 0) {
        expect(outcome, id).toBe('clean');
        expect(expected, id).toEqual([]);
      } else {
        expect(outcome, id).toBe('mismatch');
        expect(expected, id).toMatchObject([
          {
            code: 'incompatible-length',
            state: prior.length ? 'existing-mismatch' : 'newly-incompatible',
          },
        ]);
      }
    }
  });

  it('replays exact static evidence and scores only comparable pairs', () => {
    const totals = {
      truePositives: 0,
      extras: 0,
      misses: 0,
      clean: 0,
      unknown: 0,
      inconclusive: 0,
    };
    for (const { before, after, outcome, expected } of corpus.cases) {
      const id = `${before} -> ${after}`;
      const result = compareLogFieldLengthCompatibility({
        before: inventory(before),
        after: inventory(after),
      });
      expect(result, id).toStrictEqual({
        validatorVersion: '1.0.0',
        evidenceCeiling: 'static_tool',
        status: outcome === 'inconclusive' ? 'inconclusive' : 'complete',
        diagnostics: expected,
      });
      if (outcome === 'inconclusive' || outcome === 'unknown') {
        totals[outcome]++;
        continue;
      }
      if (outcome === 'clean') totals.clean++;
      const measured = score(result.diagnostics, expected);
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }
    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('Local log length rollout', { ...totals, precision, recall });
    expect(totals).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      clean: 5,
      unknown: 2,
      inconclusive: 1,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts a wrong consumer or producer location as one miss and one extra', () => {
    const { before, after, expected } = corpus.cases.find(
      (pair) => pair.before === 'base' && pair.after === 'producerFirst',
    )!;
    const input = { before: inventory(before), after: inventory(after) };
    const actual = compareLogFieldLengthCompatibility(input).diagnostics;
    const label = expected[0]!;
    if (label.code !== 'incompatible-length') throw new Error('Missing producer-first label');
    const archive = input.after.fields[0]!.consumers.find(({ id }) => id === 'archive')!;
    const oldProducer = input.before.fields[0]!.producer.location;
    for (const wrong of [
      { ...label, consumerLocations: [archive.location, archive.location] },
      { ...label, producerLocations: [oldProducer, oldProducer] },
    ]) {
      expect(score(actual, [wrong])).toEqual({ truePositives: 0, extras: 1, misses: 1 });
    }
  });
});
