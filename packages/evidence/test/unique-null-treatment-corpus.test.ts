import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareMigrationUniqueNullSemantics } from '../src/migration-unique-null-semantics.js';
import { compareUniqueNullTreatment } from '../src/unique-null-treatment.js';
import type { MigrationUniqueNullSemanticsInput } from '../src/migration-unique-null-semantics.js';

type Transition = {
  direction: 'distinct-to-not-distinct' | 'not-distinct-to-distinct';
  schema: string;
  table: string;
  constraint: string;
  columns: string[];
  nullableColumns: string[];
};
type CorpusCase = MigrationUniqueNullSemanticsInput & {
  id: string;
  description: string;
  labels: {
    category: 'positive' | 'clean' | 'unknown' | 'incomplete';
    transitions: Transition[];
    unavailable?: string;
    beforeSources: MigrationUniqueNullSemanticsInput['beforeSources'];
    afterSources: MigrationUniqueNullSemanticsInput['afterSources'];
    provenance: { validatorVersion: string; maxEvidenceLevel: 'static_tool' };
  };
  crossCheckUniqueNullTreatment: boolean;
};

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/unique-null-treatment-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function structuralKey(value: Transition): string {
  return JSON.stringify([
    value.direction,
    value.schema,
    value.table,
    value.constraint,
    [...value.columns].sort(),
    [...value.nullableColumns].sort(),
  ]);
}

function oneToOneMatch(expected: readonly Transition[], observed: readonly Transition[]): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = structuralKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = structuralKey(item);
    const count = remaining.get(key) ?? 0;
    if (!count) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

function observedTransitions(example: CorpusCase): Transition[] {
  return compareMigrationUniqueNullSemantics(example).diagnostics.flatMap((diagnostic) =>
    diagnostic.code === 'unique-null-semantics-changed'
      ? [
          {
            direction: diagnostic.direction,
            schema: diagnostic.schema,
            table: diagnostic.table,
            constraint: diagnostic.constraint,
            columns: [...diagnostic.columns],
            nullableColumns: [...diagnostic.nullableColumns],
          },
        ]
      : [],
  );
}

function score(cases: readonly CorpusCase[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const unavailableCases = cases.filter(
    ({ labels }) => labels.category === 'unknown' || labels.category === 'incomplete',
  );
  for (const example of cases.filter(
    ({ labels }) => labels.category === 'positive' || labels.category === 'clean',
  )) {
    const expected = example.labels.transitions;
    const observed = observedTransitions(example);
    const unmatchedExpected = [...expected];
    for (const item of observed) {
      const index = unmatchedExpected.findIndex(
        (candidate) => structuralKey(candidate) === structuralKey(item),
      );
      if (index < 0) falsePositives++;
      else {
        truePositives++;
        unmatchedExpected.splice(index, 1);
      }
    }
    falseNegatives += unmatchedExpected.length;
  }
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
    cleanCaseFalsePositives: cases
      .filter(({ labels }) => labels.category === 'clean')
      .reduce((sum, item) => sum + observedTransitions(item).length, 0),
    unknownCases: unavailableCases
      .filter(({ labels }) => labels.category === 'unknown')
      .map(({ id }) => id),
    incompleteCases: unavailableCases
      .filter(({ labels }) => labels.category === 'incomplete')
      .map(({ id }) => id),
  };
}

describe('unique null treatment fictional corpus', () => {
  it('covers exact labels, qualified keys, both source locations, and provenance', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'changed-membership',
      'incomplete-after',
      'metadata-change-all-non-null',
      'missing-nullability',
      'relaxed-overlapping-composite',
      'renamed-key',
      'tightened-overlapping-composite',
      'unchanged-treatment',
      'unknown-treatment',
    ]);
    for (const example of corpus.cases) {
      const result = compareMigrationUniqueNullSemantics(example);
      expect(result.provenance, example.id).toEqual(example.labels.provenance);
      expect(
        oneToOneMatch(example.labels.transitions, observedTransitions(example)),
        example.id,
      ).toBe(true);
      for (const diagnostic of result.diagnostics) {
        if (diagnostic.code === 'unique-null-semantics-changed') {
          expect(diagnostic.beforeSources, example.id).toEqual(example.labels.beforeSources);
          expect(diagnostic.afterSources, example.id).toEqual(example.labels.afterSources);
        } else {
          expect(diagnostic).toEqual({
            code: 'unique-null-semantics-inventory-incomplete',
            side: example.labels.unavailable,
          });
        }
      }
    }
  });

  it('rejects wrong schema, constraint, direction, columns, and duplicate labels', () => {
    const positive = corpus.cases.find(({ id }) => id === 'tightened-overlapping-composite')!;
    const expected = positive.labels.transitions[0]!;
    const observed = observedTransitions(positive);
    expect(oneToOneMatch([], observed)).toBe(false);
    expect(oneToOneMatch([{ ...expected, schema: 'archive' }], observed)).toBe(false);
    expect(oneToOneMatch([{ ...expected, constraint: 'other_key' }], observed)).toBe(false);
    expect(oneToOneMatch([{ ...expected, direction: 'not-distinct-to-distinct' }], observed)).toBe(
      false,
    );
    expect(oneToOneMatch([{ ...expected, columns: ['tenant_id'] }], observed)).toBe(false);
    expect(oneToOneMatch([expected, expected], observed)).toBe(false);
  });

  it('cross-checks explicit overlapping cases and scores clean and unavailable cases separately', () => {
    for (const example of corpus.cases.filter(
      ({ crossCheckUniqueNullTreatment }) => crossCheckUniqueNullTreatment,
    )) {
      const result = compareUniqueNullTreatment({
        before: {
          complete: example.before.complete,
          tables: example.before.tables,
          columns: (example.before.nullableColumns ?? []).flatMap((item) =>
            item.nullable === null ? [] : [{ ...item, nullable: item.nullable }],
          ),
          constraints: example.before.constraints.map((item) => ({
            ...item,
            ...(item.nulls === 'distinct'
              ? { nullsTreatment: 'nulls-distinct' as const }
              : item.nulls === 'not-distinct'
                ? { nullsTreatment: 'nulls-not-distinct' as const }
                : {}),
          })),
        },
        after: {
          complete: example.after.complete,
          tables: example.after.tables,
          columns: (example.after.nullableColumns ?? []).flatMap((item) =>
            item.nullable === null ? [] : [{ ...item, nullable: item.nullable }],
          ),
          constraints: example.after.constraints.map((item) => ({
            ...item,
            ...(item.nulls === 'distinct'
              ? { nullsTreatment: 'nulls-distinct' as const }
              : item.nulls === 'not-distinct'
                ? { nullsTreatment: 'nulls-not-distinct' as const }
                : {}),
          })),
        },
        sources: [...example.beforeSources, ...example.afterSources],
      });
      const expected = example.labels.transitions.map(
        ({ direction, schema, table, columns, nullableColumns }) => ({
          code:
            direction === 'distinct-to-not-distinct'
              ? 'unique-null-treatment-tightened'
              : 'unique-null-treatment-relaxed',
          schema,
          table,
          columns,
          nullableColumns,
        }),
      );
      const actual = result.diagnostics
        .filter(
          (item) =>
            item.code === 'unique-null-treatment-tightened' ||
            item.code === 'unique-null-treatment-relaxed',
        )
        .map(({ code, schema, table, columns, nullableColumns }) => ({
          code,
          schema,
          table,
          columns,
          nullableColumns,
        }));
      expect(actual, example.id).toEqual(expected);
    }

    expect(score(corpus.cases)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      cleanCaseFalsePositives: 0,
      unknownCases: ['unknown-treatment', 'missing-nullability'],
      incompleteCases: ['incomplete-after'],
    });
    for (const example of corpus.cases.filter(({ labels }) => labels.category === 'unknown')) {
      expect(observedTransitions(example), example.id).toEqual([]);
    }
    const incomplete = corpus.cases.find(({ id }) => id === 'incomplete-after')!;
    expect(compareMigrationUniqueNullSemantics(incomplete).diagnostics).toEqual([
      { code: 'unique-null-semantics-inventory-incomplete', side: 'after' },
    ]);
  });
});
