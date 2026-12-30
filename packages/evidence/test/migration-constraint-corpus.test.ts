import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationUniqueConstraints,
  type MigrationUniqueConstraintsInput,
} from '../src/migration-unique-constraints.js';

type Addition = { schema: string; table: string; columns: string[] };
type CorpusCase = MigrationUniqueConstraintsInput & {
  id: string;
  description: string;
  labels: {
    additions: Addition[];
    uncertain: boolean;
    sourceAttribution: MigrationUniqueConstraintsInput['sources'];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/migration-constraint-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function additionKey(value: Addition): string {
  return JSON.stringify([value.schema, value.table, [...value.columns].sort()]);
}

function oneToOneMatch(expected: readonly Addition[], observed: readonly Addition[]): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = additionKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = additionKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'added-composite',
  'reordered-columns',
  'renamed-constraint',
  'same-table-name-other-schema',
  'corrected-migration-final-state',
  'unsupported-expression-with-genuine-addition',
  'incomplete-inventory-with-genuine-addition',
];

describe('migration unique constraint fictional corpus', () => {
  it('covers exactly the authored cases and independently checks labels and source attribution', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareMigrationUniqueConstraints(example);
      const observed = result.diagnostics.flatMap((diagnostic) => {
        expect(diagnostic.sources).toEqual(example.labels.sourceAttribution);
        return diagnostic.code === 'unique-constraint-added'
          ? [
              {
                schema: diagnostic.schema,
                table: diagnostic.table,
                columns: [...diagnostic.columns],
              },
            ]
          : [];
      });
      expect(
        oneToOneMatch(example.labels.additions, observed),
        `${example.id}: every independently labeled addition must match exactly once`,
      ).toBe(true);
      expect(
        result.diagnostics.some(
          (diagnostic) => diagnostic.code === 'unique-constraint-inventory-incomplete',
        ),
        `${example.id}: inventory uncertainty must be represented`,
      ).toBe(example.labels.uncertain);
    }
  });

  it('rejects a deliberately wrong label and reports precision, recall and unavailable cases separately', () => {
    const positive = corpus.cases.find(({ id }) => id === 'added-composite')!;
    const observation = compareMigrationUniqueConstraints(positive).diagnostics.flatMap((item) =>
      item.code === 'unique-constraint-added'
        ? [{ schema: item.schema, table: item.table, columns: [...item.columns] }]
        : [],
    );
    expect(oneToOneMatch([], observation)).toBe(false);

    const measured = corpus.cases.filter(({ labels }) => !labels.uncertain);
    const uncertain = corpus.cases.filter(({ labels }) => labels.uncertain);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of measured) {
      const observed = compareMigrationUniqueConstraints(example).diagnostics.flatMap((item) =>
        item.code === 'unique-constraint-added'
          ? [{ schema: item.schema, table: item.table, columns: [...item.columns] }]
          : [],
      );
      const expectedKeys = new Map<string, number>();
      for (const label of example.labels.additions) {
        const key = additionKey(label);
        expectedKeys.set(key, (expectedKeys.get(key) ?? 0) + 1);
      }
      for (const item of observed) {
        const key = additionKey(item);
        const count = expectedKeys.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) expectedKeys.delete(key);
          else expectedKeys.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...expectedKeys.values()].reduce((sum, count) => sum + count, 0);
    }

    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      unavailableCases: uncertain.map(({ id }) => id),
    }).toEqual({
      precision: 1,
      recall: 1,
      unavailableCases: ['incomplete-inventory-with-genuine-addition'],
    });
    const uncertainResult = compareMigrationUniqueConstraints(uncertain[0]!);
    expect(
      uncertainResult.diagnostics.some((item) => item.code === 'unique-constraint-added'),
    ).toBe(false);
  });
});
