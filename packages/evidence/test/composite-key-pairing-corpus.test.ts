import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyColumnOrder,
  type MigrationForeignKeyColumnOrderInput,
} from '../src/migration-foreign-key-column-order.js';

type Pair = { column: string; referencedColumn: string };
type Remapping = {
  foreignKey: { schema: string; table: string; constraint: string };
  before: Pair[];
  after: Pair[];
  sources: { path: string; line: number }[];
};
type CorpusCase = MigrationForeignKeyColumnOrderInput & {
  id: string;
  description: string;
  status: 'seeded' | 'clean' | 'unavailable';
  labels: {
    conclusive: boolean;
    remappings: Remapping[];
    sourceAttribution: { path: string; line: number }[];
    provenance: { validatorVersion: string; maxEvidenceLevel: 'static_tool' };
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/composite-key-pairing-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function diagnosticKey(value: Remapping): string {
  return JSON.stringify(value);
}

function oneToOneMatch(expected: readonly Remapping[], observed: readonly Remapping[]): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = diagnosticKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = diagnosticKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

function observedRemappings(example: CorpusCase): Remapping[] {
  return compareMigrationForeignKeyColumnOrder(example)
    .diagnostics.filter((item) => item.code === 'changed-foreign-key-column-pairing')
    .map((item) => ({
      foreignKey: item.foreignKey,
      before: [...item.before],
      after: [...item.after],
      sources: [...item.sources],
    }));
}

function score(cases: readonly CorpusCase[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const unavailableCases: string[] = [];

  for (const example of cases) {
    if (!example.labels.conclusive) {
      unavailableCases.push(example.id);
      continue;
    }
    const observed = observedRemappings(example);
    const remaining = new Map<string, number>();
    for (const label of example.labels.remappings) {
      const key = diagnosticKey(label);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    for (const item of observed) {
      const key = diagnosticKey(item);
      const count = remaining.get(key) ?? 0;
      if (count === 0) falsePositives++;
      else {
        truePositives++;
        if (count === 1) remaining.delete(key);
        else remaining.set(key, count - 1);
      }
    }
    falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
  }

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator: truePositives + falsePositives,
    recallDenominator: truePositives + falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
    unavailableCases,
  };
}

const expectedCaseIds = [
  'one-sided-rotation',
  'joint-permutation',
  'partial-swap',
  'same-name-distinct-schemas',
  'changed-target-table',
  'ambiguous-identity',
  'incomplete-after-snapshot',
];

describe('composite key pairing evaluation corpus', () => {
  it('replays the exact independently labeled cases, pair order, and migration locations', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareMigrationForeignKeyColumnOrder(example);
      expect(result.conclusive, `${example.id}: conclusiveness`).toBe(example.labels.conclusive);
      expect(result.provenance, `${example.id}: provenance`).toEqual(example.labels.provenance);
      expect(
        result.diagnostics.flatMap((item) => item.sources),
        `${example.id}: source locations`,
      ).toEqual(example.labels.sourceAttribution);
      if (example.labels.conclusive) {
        expect(
          oneToOneMatch(example.labels.remappings, observedRemappings(example)),
          `${example.id}: one-to-one labels`,
        ).toBe(true);
      } else {
        expect(result.diagnostics.map(({ code }) => code)).toEqual([
          example.id === 'ambiguous-identity'
            ? 'foreign-key-column-order-inconclusive'
            : 'foreign-key-column-order-inventory-incomplete',
        ]);
      }
    }
  });

  it('scores seeded and clean cases separately from unavailable snapshots', () => {
    expect(score(corpus.cases)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
      unavailableCases: ['ambiguous-identity', 'incomplete-after-snapshot'],
    });
  });

  it('makes precision and recall fail when an expected pairing label is perturbed', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'one-sided-rotation')!;
    const [expected] = seeded.labels.remappings;
    const perturbed: CorpusCase = {
      ...seeded,
      labels: {
        ...seeded.labels,
        remappings: [
          {
            ...expected!,
            after: expected!.after.map((pair, index) =>
              index === 0 ? { ...pair, referencedColumn: 'wrong_parent_column' } : pair,
            ),
          },
        ],
      },
    };
    const measured = score(
      corpus.cases.map((example) => (example.id === seeded.id ? perturbed : example)),
    );
    expect(measured.precision).toBe(2 / 3);
    expect(measured.recall).toBe(2 / 3);
    expect(oneToOneMatch(perturbed.labels.remappings, observedRemappings(perturbed))).toBe(false);
  });
});
