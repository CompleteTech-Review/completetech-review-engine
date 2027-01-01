import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationDecimalCapacity,
  type MigrationDecimalCapacityInput,
} from '../src/migration-decimal-capacity.js';
import {
  compareMigrationTimePrecision,
  type MigrationTimePrecisionInput,
} from '../src/migration-time-precision.js';

type Label = {
  kind: 'reduced-decimal-integral-capacity' | 'reduced-decimal-scale' | 'reduced-time-precision';
  schema: string;
  table: string;
  column: string;
};
type CorpusCase = {
  id: string;
  description: string;
  before: {
    complete: boolean;
    decimalColumns: MigrationDecimalCapacityInput['before']['columns'];
    temporalColumns: MigrationTimePrecisionInput['before']['columns'];
  };
  after: {
    complete: boolean;
    decimalColumns: MigrationDecimalCapacityInput['after']['columns'];
    temporalColumns: MigrationTimePrecisionInput['after']['columns'];
  };
  sources: MigrationDecimalCapacityInput['sources'];
  labels: Label[];
  availability: 'measured' | 'clean-control' | 'unavailable';
  unavailableReason?: string;
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      './fixtures/evaluation/migration-time-and-scale-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function labelKey(value: Label): string {
  return JSON.stringify([value.kind, value.schema, value.table, value.column]);
}

function oneToOneMatch(expected: readonly Label[], observed: readonly Label[]): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = labelKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = labelKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

function replay(example: CorpusCase): Label[] {
  const decimal = compareMigrationDecimalCapacity({
    before: { complete: example.before.complete, columns: example.before.decimalColumns },
    after: { complete: example.after.complete, columns: example.after.decimalColumns },
    sources: example.sources,
  });
  const temporal = compareMigrationTimePrecision({
    before: { complete: example.before.complete, columns: example.before.temporalColumns },
    after: { complete: example.after.complete, columns: example.after.temporalColumns },
    sources: example.sources,
  });
  const observed: Label[] = decimal.diagnostics.map((diagnostic) => ({
    kind: diagnostic.code,
    ...diagnostic.column,
  }));
  for (const diagnostic of temporal.diagnostics) {
    if (diagnostic.code === 'reduced-time-precision') {
      observed.push({ kind: diagnostic.code, ...diagnostic.column });
    }
  }
  for (const diagnostic of [...decimal.diagnostics, ...temporal.diagnostics]) {
    expect(diagnostic.sources, `${example.id}: source attribution`).toEqual(example.sources);
  }
  return observed;
}

const expectedCaseIds = [
  'ledger-integral-and-time-truncation',
  'fractional-scale-loss',
  'same-name-different-schemas',
  'safe-widening-control',
  'time-zone-semantics-change',
  'unresolved-dialect-defaults',
];

describe('migration time and decimal scale fictional corpus', () => {
  it('replays every authored case against independent qualified labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
    for (const example of corpus.cases) {
      const observed = replay(example);
      if (example.availability === 'unavailable') {
        expect(example.unavailableReason).toBeTruthy();
        expect(observed).toEqual([]);
        const temporal = compareMigrationTimePrecision({
          before: { complete: example.before.complete, columns: example.before.temporalColumns },
          after: { complete: example.after.complete, columns: example.after.temporalColumns },
          sources: example.sources,
        });
        expect(temporal.diagnostics.map(({ code }) => code)).toEqual(
          example.id === 'time-zone-semantics-change'
            ? ['time-precision-incomparable']
            : ['time-precision-unknown'],
        );
        continue;
      }
      expect(
        oneToOneMatch(example.labels, observed),
        `${example.id}: independently labeled losses must match exactly once`,
      ).toBe(true);
    }
  });

  it('measures conclusive cases and keeps unavailable evidence outside the denominators', () => {
    const measured = corpus.cases.filter(({ availability }) => availability === 'measured');
    const cleanControls = corpus.cases.filter(
      ({ availability }) => availability === 'clean-control',
    );
    const unavailable = corpus.cases.filter(({ availability }) => availability === 'unavailable');
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of [...measured, ...cleanControls]) {
      const expected = new Map<string, number>();
      for (const item of example.labels) {
        const key = labelKey(item);
        expected.set(key, (expected.get(key) ?? 0) + 1);
      }
      for (const item of replay(example)) {
        const key = labelKey(item);
        const count = expected.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) expected.delete(key);
          else expected.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...expected.values()].reduce((sum, count) => sum + count, 0);
    }
    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      measuredCases: measured.map(({ id }) => id),
      cleanControlCases: cleanControls.map(({ id }) => id),
      unavailableCases: unavailable.map(({ id }) => id),
    }).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      measuredCases: [
        'ledger-integral-and-time-truncation',
        'fractional-scale-loss',
        'same-name-different-schemas',
      ],
      cleanControlCases: ['safe-widening-control'],
      unavailableCases: ['time-zone-semantics-change', 'unresolved-dialect-defaults'],
    });
  });

  it('detects an independently perturbed label as both a miss and an extra result', () => {
    const example = corpus.cases.find(({ id }) => id === 'fractional-scale-loss')!;
    const observed = replay(example);
    const wrongLabel = [{ ...example.labels[0]!, column: 'wrong_column' }];
    expect(oneToOneMatch(wrongLabel, observed)).toBe(false);

    const perturbedExpected = new Map(wrongLabel.map((item) => [labelKey(item), 1]));
    let truePositives = 0;
    let falsePositives = 0;
    for (const item of observed) {
      const key = labelKey(item);
      const count = perturbedExpected.get(key) ?? 0;
      if (count > 0) {
        truePositives++;
        perturbedExpected.delete(key);
      } else falsePositives++;
    }
    const falseNegatives = [...perturbedExpected.values()].reduce((sum, count) => sum + count, 0);
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});
