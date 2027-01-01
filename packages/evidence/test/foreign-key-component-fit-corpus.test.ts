import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationCompositeNullability,
  type ColumnNullability,
  type ForeignKeyMatchType,
} from '../src/migration-composite-nullability.js';
import {
  compareMigrationForeignKeyTypeFit,
  type ForeignKeyIdentity,
  type MigrationSource,
} from '../src/migration-foreign-key-type-fit.js';

type Declarations = {
  complete: boolean;
  child: Record<string, { type: string; nullability: ColumnNullability }>;
  parents: Record<string, Record<string, Record<string, string>>>;
};

type CorpusCase = {
  id: string;
  after: Declarations;
  sources: MigrationSource[];
  labels: {
    typeFit: Omit<ReturnType<typeof compareMigrationForeignKeyTypeFit>, 'provenance'>;
    nullability: Omit<ReturnType<typeof compareMigrationCompositeNullability>, 'provenance'>;
  };
};

type Corpus = {
  version: number;
  child: { schema: string; table: string };
  foreignKeys: (Omit<ForeignKeyIdentity, 'schema' | 'table'> & { match: ForeignKeyMatchType })[];
  typeCompatibilityGroups: Record<string, string>;
  before: Declarations;
  cases: CorpusCase[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/foreign-key-component-fit-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

// Both comparators see the same retained keys and the same declaration for each shared column.
function inventories({ complete, child, parents }: Declarations) {
  return {
    typeFit: {
      complete,
      foreignKeys: corpus.foreignKeys.map(({ match: _match, ...key }) => {
        const parent = parents[key.referencedSchema]![key.referencedTable]!;
        return {
          ...corpus.child,
          ...key,
          columnTypes: key.columns.map((name) => child[name]!.type),
          referencedColumnTypes: key.referencedColumns.map((name) => parent[name]!),
        };
      }),
    },
    nullability: {
      complete,
      foreignKeys: corpus.foreignKeys.map(({ constraint, match, columns }) => ({
        table: corpus.child,
        constraint,
        match,
        columns: columns.map((name) => ({ name, nullability: child[name]!.nullability })),
      })),
    },
  };
}

function replay(item: CorpusCase) {
  const before = inventories(corpus.before);
  const after = inventories(item.after);
  return {
    typeFit: compareMigrationForeignKeyTypeFit({
      before: before.typeFit,
      after: after.typeFit,
      typeCompatibilityGroups: corpus.typeCompatibilityGroups,
      sources: item.sources,
    }),
    nullability: compareMigrationCompositeNullability({
      before: before.nullability,
      after: after.nullability,
      sources: item.sources,
    }),
  };
}

function score(actual: readonly unknown[], labels: readonly unknown[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('DataGuard foreign key component fit corpus v1', () => {
  it('covers the fixed set of migration cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'parent-type-only',
      'partial-match-full-only',
      'different-components',
      'all-components-tightened',
      'compatible-aligned-pairs',
      'shared-child-column',
      'missing-type-group',
      'mixed-type-coverage',
      'incomplete-inventory',
    ]);
  });

  const runs = corpus.cases.map((item) => ({ item, result: replay(item) }));

  it('checks the exact reasons and locations for inconclusive type comparisons', () => {
    for (const { item, result } of runs) {
      expect(result.typeFit.inconclusive, item.id).toStrictEqual(item.labels.typeFit.inconclusive);
      for (const issue of result.typeFit.inconclusive) {
        if (issue.code === 'missing-type-group') {
          console.info('Unmapped foreign key types', {
            case: item.id,
            constraint: issue.foreignKey?.constraint,
            position: issue.position,
            missingTypes: issue.missingTypes,
          });
        }
      }
    }
  });

  it.each([
    {
      comparator: 'typeFit',
      complete: 6,
      truePositives: 4,
      inconclusive: ['missing-type-group', 'mixed-type-coverage', 'incomplete-inventory'],
    },
    {
      comparator: 'nullability',
      complete: 8,
      truePositives: 5,
      inconclusive: ['incomplete-inventory'],
    },
  ] as const)('scores $comparator by exact identity on complete comparisons', (expected) => {
    const { comparator } = expected;
    const totals = { complete: 0, truePositives: 0, extras: 0, misses: 0 };
    const inconclusive: string[] = [];
    for (const { item, result } of runs) {
      const actual = result[comparator];
      const labels = item.labels[comparator];
      const context = `${item.id} / ${comparator}`;
      expect(actual.provenance, context).toStrictEqual({
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      });
      expect(actual.conclusive, context).toBe(labels.conclusive);
      if (!actual.conclusive) {
        inconclusive.push(item.id);
        expect(actual.diagnostics, context).toStrictEqual(labels.diagnostics);
        continue;
      }

      const counts = score(actual.diagnostics, labels.diagnostics);
      expect(counts, context).toEqual({
        truePositives: labels.diagnostics.length,
        extras: 0,
        misses: 0,
      });
      totals.complete++;
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }

    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    const metrics = { comparator, ...totals, precision, recall, inconclusive };
    console.info('DataGuard foreign key component fit corpus v1', metrics);
    expect(metrics).toEqual({ ...expected, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('charges a substituted position or remaining nullable member as one miss and one extra', () => {
    const item = corpus.cases.find(({ id }) => id === 'shared-child-column')!;
    const { typeFit, nullability } = replay(item);
    const types = item.labels.typeFit.diagnostics;
    const members = item.labels.nullability.diagnostics;
    const penalty = { truePositives: 1, extras: 1, misses: 1 };
    const wrongPosition = { ...types[0]!, position: types[1]!.position };
    const wrongMembers = {
      ...members[0]!,
      affectedNullableColumns: members[1]!.affectedNullableColumns,
    };
    expect(score(typeFit.diagnostics, types.with(0, wrongPosition))).toEqual(penalty);
    expect(score(nullability.diagnostics, members.with(0, wrongMembers))).toEqual(penalty);
    const duplicate = typeFit.diagnostics[0]!;
    expect(score([duplicate, duplicate], types)).toEqual(penalty);
  });
});
