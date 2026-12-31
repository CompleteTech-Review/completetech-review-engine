import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyIndexCoverage,
  type ForeignKeyIndexCoverageDiagnostic as Diagnostic,
  type ForeignKeyIndexSnapshot,
  type ForeignKeyReference,
  type LookupIndexDefinition,
  type MigrationForeignKeyIndexCoverageInput as Input,
} from '../src/migration-foreign-key-index-coverage.js';

type Index = Omit<LookupIndexDefinition, 'schema' | 'table'>;
type Loss = Extract<Diagnostic, { code: 'foreign-key-index-coverage-lost' }>;
type LossLabels = Record<string, string[]>;
interface Comparison {
  id: string;
  schema: string;
  before: Index[];
  after: Index[];
  losses: LossLabels;
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/foreign-key-support-index-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  foreignKeys: ForeignKeyReference[];
  baseline: Index[];
  sources: Input['sources'];
  expectedSources: Input['sources'];
  layouts: Record<string, string[][]>;
  transitions: Record<string, Record<string, LossLabels>>;
  cases: Omit<Comparison, 'before'>[];
  unscored: {
    id: string;
    complete: boolean;
    after: Index[];
    expected: Omit<Exclude<Diagnostic, Loss>, 'sources'>[];
  }[];
};

function snapshot(schema: string, indexes: Index[], complete = true): ForeignKeyIndexSnapshot {
  const other = schema === 'sales' ? 'archive' : 'sales';
  return {
    complete,
    foreignKeys: corpus.foreignKeys,
    indexes: [
      ...indexes.map((index) => ({ schema, table: 'orders', ...index })),
      ...corpus.baseline.map((index) => ({ schema: other, table: 'orders', ...index })),
    ],
  };
}

function inventories(item: Comparison): Input {
  return {
    before: snapshot(item.schema, item.before),
    after: snapshot(item.schema, item.after),
    sources: corpus.sources,
  };
}

// Only ordinary, fully known indexes enter the scored matrix.
function supporting(inventory: ForeignKeyIndexSnapshot, fk: ForeignKeyReference) {
  return inventory.indexes
    .filter((index) => {
      if (index.schema !== fk.schema || index.table !== fk.table) return false;
      if (
        !index.keyColumns?.length ||
        index.partial ||
        index.expressions?.length ||
        index.verified === false
      ) {
        throw new Error(`Uncertain index in scored inventory: ${index.name}`);
      }
      const prefix = new Set(index.keyColumns.slice(0, fk.columns.length));
      return isDeepStrictEqual(prefix, new Set(fk.columns));
    })
    .map((index) => index.name)
    .sort();
}

function calculatedLosses(input: Input): Loss[] {
  const losses: Loss[] = [];
  for (const foreignKey of input.before.foreignKeys) {
    const beforeSupportingIndexes = supporting(input.before, foreignKey);
    const afterSupportingIndexes = supporting(input.after, foreignKey);
    if (beforeSupportingIndexes.length && !afterSupportingIndexes.length) {
      losses.push({
        code: 'foreign-key-index-coverage-lost',
        foreignKey,
        beforeSupportingIndexes,
        afterSupportingIndexes,
        sources: corpus.expectedSources,
      });
    }
  }
  return losses.sort((a, b) => a.foreignKey.constraint.localeCompare(b.foreignKey.constraint));
}

function labels(item: Comparison): Loss[] {
  return Object.entries(item.losses).map(([constraint, beforeSupportingIndexes]) => ({
    code: 'foreign-key-index-coverage-lost',
    foreignKey: corpus.foreignKeys.find(
      (fk) => fk.schema === item.schema && fk.constraint === constraint,
    )!,
    beforeSupportingIndexes,
    afterSupportingIndexes: [],
    sources: corpus.expectedSources,
  }));
}

function permutations(columns: string[]): string[][] {
  return columns.flatMap((first) => [
    [first],
    ...permutations(columns.filter((column) => column !== first)).map((rest) => [first, ...rest]),
  ]);
}

const columns = ['tenant_id', 'customer_id', 'store_id'];

function variants(columns: string[]) {
  return [[], columns, [...columns].reverse()];
}

function* comparisons(): Generator<Comparison> {
  for (const item of corpus.cases) yield { ...item, before: corpus.baseline };

  const layouts = Object.entries(corpus.layouts).flatMap(([group, keys]) =>
    keys.map((keyColumns) => ({ group, keyColumns })),
  );
  for (const before of layouts) {
    for (const after of layouts) {
      const unused = columns.filter((column) => !after.keyColumns.includes(column));
      for (const trailing of variants(['created_at', 'status'])) {
        for (const includedColumns of variants([...unused, 'note', 'amount'])) {
          const keyColumns = [...after.keyColumns, ...trailing];
          yield {
            id: JSON.stringify([before.keyColumns, keyColumns, includedColumns]),
            schema: 'sales',
            before: [{ name: 'lookup_idx', keyColumns: before.keyColumns }],
            after: [{ name: 'lookup_idx', keyColumns, includedColumns }],
            losses: corpus.transitions[before.group]![after.group]!,
          };
        }
      }
    }
  }
}

function score(actual: readonly Diagnostic[], expected: readonly Loss[]) {
  const remaining = [...expected];
  for (const diagnostic of actual) {
    const match = remaining.findIndex((label) => isDeepStrictEqual(diagnostic, label));
    if (match !== -1) remaining.splice(match, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

const provenance = { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' };

describe('DataGuard foreign key support index corpus v1', () => {
  it('covers every ordered nonempty subset and every paired layout exactly once per variant', () => {
    expect(corpus.version).toBe(1);
    expect(Object.values(corpus.layouts).flat().sort()).toEqual(permutations(columns).sort());
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'drop-redundant-support',
      'rename-and-reorder-both',
      'lose-both-customer-indexes',
      'include-only-replacement',
      'archive-loses-store',
    ]);
    const ids = [...comparisons()].map(({ id }) => id);
    expect(ids).toHaveLength(2030);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('checks independent labels and scores exact loss evidence per comparison', () => {
    const totals = { regressions: 0, clean: 0, truePositives: 0, extras: 0, misses: 0 };
    for (const item of comparisons()) {
      const input = inventories(item);
      const expected = labels(item);
      expect(calculatedLosses(input), item.id).toStrictEqual(expected);
      const result = compareMigrationForeignKeyIndexCoverage(input);
      const measured = score(result.diagnostics, expected);
      expect(result, item.id).toStrictEqual({ provenance, diagnostics: expected });
      totals[expected.length ? 'regressions' : 'clean']++;
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }
    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('DataGuard local foreign key support index evaluation', {
      ...totals,
      precision,
      recall,
      unscored: corpus.unscored.length,
    });
    expect(totals).toEqual({
      regressions: 795,
      clean: 1235,
      truePositives: 796,
      extras: 0,
      misses: 0,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('rejects wrong schema, missing support evidence and duplicate labels', () => {
    const item = {
      ...corpus.cases.find(({ id }) => id === 'include-only-replacement')!,
      before: corpus.baseline,
    };
    const actual = compareMigrationForeignKeyIndexCoverage(inventories(item)).diagnostics;
    const expected = labels(item);
    const customer = expected[0]!;
    for (const wrong of [
      { ...customer, foreignKey: { ...customer.foreignKey, schema: 'archive' } },
      { ...customer, beforeSupportingIndexes: ['lookup_idx'] },
    ]) {
      expect(score(actual, [wrong, expected[1]!])).toEqual({
        truePositives: 1,
        misses: 1,
        extras: 1,
      });
    }
    expect(score(actual, [...expected, customer])).toEqual({
      truePositives: 2,
      misses: 1,
      extras: 0,
    });
  });

  it('checks uncertainty and incomplete inventories separately from the scored comparisons', () => {
    expect(corpus.unscored.map(({ id }) => id)).toEqual([
      'partial',
      'expression',
      'unverified',
      'incomplete',
    ]);
    for (const item of corpus.unscored) {
      const result = compareMigrationForeignKeyIndexCoverage({
        before: snapshot('sales', corpus.baseline),
        after: snapshot('sales', item.after, item.complete),
        sources: corpus.sources,
      });
      expect(result, item.id).toStrictEqual({
        provenance,
        diagnostics: item.expected.map((label) => ({ ...label, sources: corpus.expectedSources })),
      });
    }
  });
});
