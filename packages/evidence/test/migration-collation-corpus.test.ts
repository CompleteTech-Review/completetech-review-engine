import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnCollations,
  type MigrationColumnCollationInput,
  type MigrationColumnCollationDiagnostic,
} from '../src/migration-column-collation.js';

type KnownLabel = Extract<MigrationColumnCollationDiagnostic, { code: 'column-collation-changed' }>;
type UnknownLabel = Extract<
  MigrationColumnCollationDiagnostic,
  { code: 'column-collation-unresolved' }
>;
type CorpusCase = MigrationColumnCollationInput & {
  id: string;
  revisionId: string;
  description: string;
  labels: {
    known: Omit<KnownLabel, 'code' | 'sources'>[];
    unknown: Omit<UnknownLabel, 'code' | 'sources'>[];
    sourceAttribution: MigrationColumnCollationInput['sources'];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/migration-collation-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function key(value: unknown): string {
  return JSON.stringify(value);
}

function oneToOneMatch(expected: readonly unknown[], observed: readonly unknown[]): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const itemKey = key(item);
    remaining.set(itemKey, (remaining.get(itemKey) ?? 0) + 1);
  }
  for (const item of observed) {
    const itemKey = key(item);
    const count = remaining.get(itemKey) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(itemKey);
    else remaining.set(itemKey, count - 1);
  }
  return remaining.size === 0;
}

const expectedIds = [
  'seeded-r001',
  'corrected-r002',
  'clean-r003',
  'unresolved-r004',
  'reordered-r005',
];

function observations(example: CorpusCase) {
  return compareMigrationColumnCollations(example).diagnostics;
}

describe('migration column collation fictional corpus', () => {
  it('covers fixed revisions and independently matches known changes, unknowns and source coordinates', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ revisionId }) => revisionId)).size).toBe(
      corpus.cases.length,
    );

    for (const example of corpus.cases) {
      const result = compareMigrationColumnCollations(example);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.sources, `${example.id}: source coordinates`).toEqual(
          example.labels.sourceAttribution,
        );
      }
      expect(
        oneToOneMatch(
          example.labels.known,
          result.diagnostics
            .filter((item): item is KnownLabel => item.code === 'column-collation-changed')
            .map(({ code: _code, sources: _sources, ...label }) => label),
        ),
        `${example.id}: known effective collations must match once`,
      ).toBe(true);
      expect(
        oneToOneMatch(
          example.labels.unknown,
          result.diagnostics
            .filter((item): item is UnknownLabel => item.code === 'column-collation-unresolved')
            .map(({ code: _code, sources: _sources, ...label }) => label),
        ),
        `${example.id}: unresolved outcomes must match separately`,
      ).toBe(true);
    }
  });

  it('rejects a perturbed label and reports local precision, recall and unscored cases', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-r001')!;
    const observed = observations(seeded)
      .filter((item): item is KnownLabel => item.code === 'column-collation-changed')
      .map(({ code: _code, sources: _sources, ...label }) => label);
    const perturbed = seeded.labels.known.map((label, index) =>
      index === 0 ? { ...label, after: { ...label.after, name: 'deliberately-wrong' } } : label,
    );
    expect(oneToOneMatch(perturbed, observed)).toBe(false);

    const scored = corpus.cases.filter(({ labels }) => labels.unknown.length === 0);
    const unscored = corpus.cases.filter(({ labels }) => labels.unknown.length > 0);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of scored) {
      const remaining = new Map<string, number>();
      for (const label of example.labels.known) {
        const labelKey = key(label);
        remaining.set(labelKey, (remaining.get(labelKey) ?? 0) + 1);
      }
      const knownObserved = observations(example).filter(
        (item): item is KnownLabel => item.code === 'column-collation-changed',
      );
      for (const { code: _code, sources: _sources, ...label } of knownObserved) {
        const labelKey = key(label);
        const count = remaining.get(labelKey) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) remaining.delete(labelKey);
          else remaining.set(labelKey, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
    }

    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      truePositives,
      falsePositives,
      falseNegatives,
      unscoredCases: unscored.map(({ id }) => id),
    }).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      unscoredCases: ['unresolved-r004'],
    });
    expect(
      observations(unscored[0]!).filter((item) => item.code === 'column-collation-changed'),
    ).toEqual([]);
  });
});
