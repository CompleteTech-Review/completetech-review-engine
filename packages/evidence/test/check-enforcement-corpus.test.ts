import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationCheckEnforcement,
  type CheckEnforcementObservation,
  type MigrationCheckEnforcementInput,
} from '../src/migration-check-enforcement.js';

type Label = Pick<
  CheckEnforcementObservation,
  'schema' | 'table' | 'name' | 'expressionIdentity' | 'before' | 'after' | 'sources'
>;
type CorpusCase = MigrationCheckEnforcementInput & {
  id: string;
  description: string;
  labels: {
    affected: Label[];
    unavailable: boolean;
    sourceAttribution: MigrationCheckEnforcementInput['sources'];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/check-enforcement-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function key(item: Label): string {
  return JSON.stringify([
    item.schema,
    item.table,
    item.name,
    item.expressionIdentity,
    item.before,
    item.after,
    item.sources,
  ]);
}

function oneToOneMatch(expected: readonly Label[], observed: readonly Label[]): boolean {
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

const expectedCaseIds = [
  'retained-check-stops-enforcing-new-writes',
  'schema-and-table-name-collisions',
  'changed-expression-identity',
  'missing-enforcement-information',
  'incomplete-inventory',
  'validation-only-change-preserves-enforcement',
  'validation-change-paired-with-enforcement-loss',
];

function observations(example: CorpusCase): Label[] {
  return compareMigrationCheckEnforcement(example).observations.map((item) => ({
    schema: item.schema,
    table: item.table,
    name: item.name,
    expressionIdentity: item.expressionIdentity,
    before: item.before,
    after: item.after,
    sources: item.sources,
  }));
}

describe('migration CHECK enforcement fictional corpus', () => {
  it('covers exactly the authored cases and matches affected constraints and sources one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareMigrationCheckEnforcement(example);
      expect(
        oneToOneMatch(example.labels.affected, observations(example)),
        `${example.id}: labeled affected constraints and source references must match exactly once`,
      ).toBe(true);
      expect(
        result.observations.every((item) =>
          item.sources.every((source) =>
            example.labels.sourceAttribution.some(
              (expected) => expected.path === source.path && expected.line === source.line,
            ),
          ),
        ),
        `${example.id}: every observation source must have an independent source label`,
      ).toBe(true);
      expect(example.labels.unavailable).toBe(
        !example.before.complete ||
          !example.after.complete ||
          example.before.constraints.some((before) =>
            example.after.constraints.some(
              (after) =>
                before.schema === after.schema &&
                before.table === after.table &&
                before.name === after.name &&
                before.expressionIdentity === after.expressionIdentity &&
                before.enforcement === 'enabled' &&
                after.enforcement === undefined,
            ),
          ),
      );
    }
  });

  it('rejects an altered label and records precision, recall and unavailable cases', () => {
    const positive = corpus.cases.find(
      ({ id }) => id === 'retained-check-stops-enforcing-new-writes',
    )!;
    const observed = observations(positive);
    expect(oneToOneMatch([{ ...positive.labels.affected[0]!, name: 'wrong_ck' }], observed)).toBe(
      false,
    );

    const measured = corpus.cases.filter(({ labels }) => !labels.unavailable);
    const unavailable = corpus.cases.filter(({ labels }) => labels.unavailable);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of measured) {
      const expected = new Map<string, number>();
      for (const item of example.labels.affected) {
        const itemKey = key(item);
        expected.set(itemKey, (expected.get(itemKey) ?? 0) + 1);
      }
      for (const item of observations(example)) {
        const itemKey = key(item);
        const count = expected.get(itemKey) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) expected.delete(itemKey);
          else expected.set(itemKey, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...expected.values()].reduce((sum, count) => sum + count, 0);
    }

    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      unavailableCases: unavailable.map(({ id }) => id).sort(),
      measuredCases: measured.length,
      truePositives,
      falsePositives,
      falseNegatives,
    }).toEqual({
      precision: 1,
      recall: 1,
      unavailableCases: ['incomplete-inventory', 'missing-enforcement-information'],
      measuredCases: 5,
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
    });
    for (const example of unavailable) expect(observations(example)).toEqual([]);
  });
});
