import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexOperatorClasses,
  type MigrationIndexOperatorClassesInput,
} from '../src/migration-index-operator-classes.js';

type Change = {
  schema: string;
  table: string;
  index: string;
  method: string;
  column: string;
  before: { schema: string; name: string };
  after: { schema: string; name: string };
};
type Uncertainty = {
  code: string;
  side: string;
  reason?: string;
  schema?: string;
  table?: string;
  name?: string;
  column?: string;
};
type CorpusCase = MigrationIndexOperatorClassesInput & {
  id: string;
  description: string;
  labels: {
    changes: Change[];
    uncertainty: Uncertainty[];
    sourceAttribution: MigrationIndexOperatorClassesInput['sources'];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/retained-index-operators-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function changeKey(value: Change): string {
  return JSON.stringify([
    value.schema,
    value.table,
    value.index,
    value.method,
    value.column,
    value.before.schema,
    value.before.name,
    value.after.schema,
    value.after.name,
  ]);
}

function oneToOneCounts(expected: readonly Change[], observed: readonly Change[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = changeKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of observed) {
    const key = changeKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) falsePositives++;
    else {
      truePositives++;
      if (count === 1) remaining.delete(key);
      else remaining.set(key, count - 1);
    }
  }
  return {
    truePositives,
    falsePositives,
    falseNegatives: [...remaining.values()].reduce((sum, count) => sum + count, 0),
  };
}

function observedChanges(example: CorpusCase): Change[] {
  return compareMigrationIndexOperatorClasses(example).diagnostics.flatMap((item) =>
    item.code === 'index-key-operator-class-changed'
      ? [
          {
            schema: item.schema,
            table: item.table,
            index: item.name,
            method: item.method,
            column: item.column,
            before: {
              schema: item.beforeOperatorClass.schema!,
              name: item.beforeOperatorClass.name!,
            },
            after: { schema: item.afterOperatorClass.schema!, name: item.afterOperatorClass.name! },
          },
        ]
      : [],
  );
}

const expectedCaseIds = [
  'qualified-class-change-after-key-reorder',
  'real-change-with-harmless-ordinal-drift',
  'explicit-and-default-same-resolution',
  'same-short-name-distinct-schemas-unchanged',
  'unresolved-default',
  'repeated-ambiguous-columns',
  'incomplete-inventory',
];

describe('retained index operator class evaluation corpus', () => {
  it('runs independently labeled synthetic cases and verifies finding attribution and uncertainty', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareMigrationIndexOperatorClasses(example);
      for (const diagnostic of result.diagnostics)
        expect(diagnostic.sources, `${example.id}: source attribution`).toEqual(
          example.labels.sourceAttribution,
        );
      expect(oneToOneCounts(example.labels.changes, observedChanges(example))).toEqual({
        truePositives: example.labels.changes.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      const uncertainty = result.diagnostics
        .filter((item) => item.code !== 'index-key-operator-class-changed')
        .map(({ sources: _sources, ...item }) => item);
      expect(uncertainty, `${example.id}: explicit uncertainty behavior`).toEqual(
        [...example.labels.uncertainty].sort((a, b) => a.side.localeCompare(b.side)),
      );
    }
  });

  it('scores exact qualified changes one to one and reports clean-case false positives separately', () => {
    const measured = corpus.cases.filter(({ labels }) => labels.uncertainty.length === 0);
    const uncertain = corpus.cases.filter(({ labels }) => labels.uncertainty.length > 0);
    const totals = measured.reduce(
      (sum, example) => {
        const counts = oneToOneCounts(example.labels.changes, observedChanges(example));
        return {
          truePositives: sum.truePositives + counts.truePositives,
          falsePositives: sum.falsePositives + counts.falsePositives,
          falseNegatives: sum.falseNegatives + counts.falseNegatives,
          cleanCases: sum.cleanCases + (example.labels.changes.length === 0 ? 1 : 0),
          cleanCaseFalsePositives:
            sum.cleanCaseFalsePositives +
            (example.labels.changes.length === 0 && counts.falsePositives > 0 ? 1 : 0),
        };
      },
      {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        cleanCases: 0,
        cleanCaseFalsePositives: 0,
      },
    );
    expect({
      precision: totals.truePositives / (totals.truePositives + totals.falsePositives),
      recall: totals.truePositives / (totals.truePositives + totals.falseNegatives),
      cleanCaseFalsePositives: totals.cleanCaseFalsePositives,
      cleanCaseFalsePositiveRate: totals.cleanCaseFalsePositives / totals.cleanCases,
      excludedUncertainCases: uncertain.map(({ id }) => id).sort(),
    }).toEqual({
      precision: 1,
      recall: 1,
      cleanCaseFalsePositives: 0,
      cleanCaseFalsePositiveRate: 0,
      excludedUncertainCases: [
        'incomplete-inventory',
        'repeated-ambiguous-columns',
        'unresolved-default',
      ],
    });
  });
});
