import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeys,
  type ForeignKeyDefinition,
  type MigrationForeignKeyInput,
  type MigrationForeignKeySource,
} from '../src/migration-foreign-key-delta.js';

type ColumnPair = { source: string; target: string };
type StructuralRemoval = {
  source: { schema: string; table: string };
  target: { schema: string; table: string };
  pairs: ColumnPair[];
};
type CorpusCase = MigrationForeignKeyInput & {
  id: string;
  description: string;
  labels: {
    conclusive: boolean;
    removals: StructuralRemoval[];
    sourceAttribution: MigrationForeignKeySource[];
    provenance: {
      validatorVersion: string;
      maxEvidenceLevel: 'static_tool';
    };
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/migration-foreign-key-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function toStructuralRemoval(foreignKey: ForeignKeyDefinition): StructuralRemoval {
  return {
    source: { ...foreignKey.source },
    target: { ...foreignKey.target },
    pairs: foreignKey.sourceColumns.map((source, index) => ({
      source,
      target: foreignKey.targetColumns[index]!,
    })),
  };
}

function structuralKey(value: StructuralRemoval): string {
  const sortedPairs = [...value.pairs]
    .map(({ source, target }) => [source, target] as const)
    .sort(([aSource, aTarget], [bSource, bTarget]) =>
      aSource < bSource
        ? -1
        : aSource > bSource
          ? 1
          : aTarget < bTarget
            ? -1
            : aTarget > bTarget
              ? 1
              : 0,
    );
  return JSON.stringify([
    value.source.schema,
    value.source.table,
    value.target.schema,
    value.target.table,
    sortedPairs,
  ]);
}

function oneToOneMatch(
  expected: readonly StructuralRemoval[],
  observed: readonly StructuralRemoval[],
): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = structuralKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = structuralKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

function scoreFixtureCases(cases: readonly CorpusCase[]) {
  const conclusiveCases = cases.filter(({ labels }) => labels.conclusive);
  const unavailableCases = cases.filter(({ labels }) => !labels.conclusive);
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;

  for (const example of conclusiveCases) {
    const result = compareMigrationForeignKeys(example);
    if (!result.conclusive) {
      throw new Error(`${example.id}: conclusive case returned inconclusive result`);
    }
    const observed = result.diagnostics
      .filter((item) => item.code === 'removed-foreign-key')
      .map((item) => toStructuralRemoval(item.foreignKey));
    const expectedKeys = new Map<string, number>();
    for (const label of example.labels.removals) {
      const key = structuralKey(label);
      expectedKeys.set(key, (expectedKeys.get(key) ?? 0) + 1);
    }
    for (const item of observed) {
      const key = structuralKey(item);
      const count = expectedKeys.get(key) ?? 0;
      if (count > 0) {
        truePositives++;
        if (count === 1) expectedKeys.delete(key);
        else expectedKeys.set(key, count - 1);
      } else {
        falsePositives++;
      }
    }
    falseNegatives += [...expectedKeys.values()].reduce((sum, count) => sum + count, 0);
  }

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
    unavailableCases: unavailableCases.map(({ id }) => id),
  };
}

const expectedCaseIds = [
  'removed-composite-relationship',
  'surviving-same-name-other-schema',
  'swapped-column-pairing',
  'reordered-declarations',
  'changed-constraint-name',
  'corrected-final-snapshot',
  'incomplete-collection',
];

describe('migration foreign key fictional corpus', () => {
  it('covers exactly the authored cases and checks structural labels, coordinates and static provenance', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareMigrationForeignKeys(example);
      expect(result.conclusive, `${example.id}: conclusiveness must match label`).toBe(
        example.labels.conclusive,
      );
      expect(result.provenance, `${example.id}: static provenance must match label`).toEqual(
        example.labels.provenance,
      );

      const observed: StructuralRemoval[] = [];
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.code).toBe('removed-foreign-key');
        expect(
          diagnostic.sources,
          `${example.id}: reported migration coordinates must match label exactly`,
        ).toEqual(example.labels.sourceAttribution);
        observed.push(toStructuralRemoval(diagnostic.foreignKey));
      }

      expect(
        observed.length,
        `${example.id}: removal count must match independent label count`,
      ).toBe(example.labels.removals.length);
      expect(
        oneToOneMatch(example.labels.removals, observed),
        `${example.id}: every independently labeled removal must match structurally once`,
      ).toBe(true);
    }
  });

  it('rejects deliberately wrong labels including swapped column pairs and wrong schemas', () => {
    const positive = corpus.cases.find(({ id }) => id === 'removed-composite-relationship')!;
    const observed = compareMigrationForeignKeys(positive).diagnostics.map((item) =>
      toStructuralRemoval(item.foreignKey),
    );
    const original = positive.labels.removals[0]!;

    expect(oneToOneMatch([], observed)).toBe(false);
    expect(
      oneToOneMatch(
        [
          {
            ...original,
            source: { schema: 'archive', table: original.source.table },
          },
        ],
        observed,
      ),
    ).toBe(false);
    expect(
      oneToOneMatch(
        [
          {
            ...original,
            pairs: [
              { source: 'tenant_id', target: 'id' },
              { source: 'customer_id', target: 'tenant_id' },
            ],
          },
        ],
        observed,
      ),
    ).toBe(false);
    expect(oneToOneMatch([original, original], observed)).toBe(false);
  });

  it('keeps unavailable comparisons out of clean passes and reports precision and recall separately', () => {
    const scores = scoreFixtureCases(corpus.cases);
    expect(scores).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unavailableCases: ['incomplete-collection'],
    });

    const unavailable = corpus.cases.find(({ id }) => id === 'incomplete-collection')!;
    const result = compareMigrationForeignKeys(unavailable);
    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
  });
});
