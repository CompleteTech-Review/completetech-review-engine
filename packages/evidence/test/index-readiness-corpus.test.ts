import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexAvailability,
  type MigrationIndexAvailabilityInput,
  type MigrationIndexAvailabilityDiagnostic,
} from '../src/migration-index-availability.js';

type Transition = Extract<
  MigrationIndexAvailabilityDiagnostic,
  { code: 'index-became-invalid' | 'index-became-unready' }
>;
type CorpusCase = MigrationIndexAvailabilityInput & {
  id: string;
  description: string;
  labels: {
    transitions: Omit<Transition, 'sources'>[];
    unknown: boolean;
    sourceAttribution: MigrationIndexAvailabilityInput['sources'];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/index-readiness-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function transitionKey(item: Omit<Transition, 'sources'> | Transition): string {
  return JSON.stringify([item.code, item.schema, item.table, item.name]);
}

function scoreOneToOne(
  expected: readonly Omit<Transition, 'sources'>[],
  observed: readonly Transition[],
) {
  const remaining = expected.map(transitionKey);
  let truePositives = 0;
  for (const item of observed) {
    const index = remaining.indexOf(transitionKey(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = observed.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: observed.length ? truePositives / observed.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const expectedCaseIds = [
  'validity-loss-only',
  'readiness-loss-only',
  'both-flags-lost',
  'already-invalid-loses-readiness',
  'recovery-is-not-loss',
  'removed-index-is-not-compared',
  'same-index-name-distinct-schemas',
  'missing-flag-visible-candidate',
  'incomplete-inventory-visible-candidate',
];

describe('migration index availability fictional corpus', () => {
  it('matches independent transition labels, exact identities and source attribution', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareMigrationIndexAvailability(example);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.sources, `${example.id}: source attribution`).toEqual(
          example.labels.sourceAttribution,
        );
      }
      const observed = result.diagnostics.filter(
        (diagnostic): diagnostic is Transition =>
          diagnostic.code === 'index-became-invalid' || diagnostic.code === 'index-became-unready',
      );
      expect(
        scoreOneToOne(example.labels.transitions, observed),
        `${example.id}: diagnostic code and complete identity match one to one`,
      ).toEqual({
        truePositives: example.labels.transitions.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: example.labels.transitions.length ? 1 : null,
        recall: example.labels.transitions.length ? 1 : null,
      });
      expect(
        result.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === 'index-availability-inventory-incomplete' ||
            diagnostic.code === 'index-availability-inconclusive',
        ),
      ).toBe(example.labels.unknown);
    }
  });

  it('rejects a deliberately wrong table label and reports confirmed precision and recall separately from unknowns', () => {
    const positive = corpus.cases.find(({ id }) => id === 'validity-loss-only')!;
    const observation = compareMigrationIndexAvailability(positive).diagnostics.filter(
      (diagnostic): diagnostic is Transition =>
        diagnostic.code === 'index-became-invalid' || diagnostic.code === 'index-became-unready',
    );
    const wrongLabel = positive.labels.transitions.map((item) => ({
      ...item,
      table: 'wrong_table',
    }));
    expect(scoreOneToOne(wrongLabel, observation)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });

    const confirmed = corpus.cases.filter(({ labels }) => !labels.unknown);
    const unavailable = corpus.cases.filter(({ labels }) => labels.unknown);
    const expected = confirmed.flatMap(({ labels }) => labels.transitions);
    const observed = confirmed.flatMap((example) =>
      compareMigrationIndexAvailability(example).diagnostics.filter(
        (diagnostic): diagnostic is Transition =>
          diagnostic.code === 'index-became-invalid' || diagnostic.code === 'index-became-unready',
      ),
    );
    expect(scoreOneToOne(expected, observed)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable.map(({ id }) => id)).toEqual([
      'missing-flag-visible-candidate',
      'incomplete-inventory-visible-candidate',
    ]);
    for (const example of unavailable) {
      const diagnostics = compareMigrationIndexAvailability(example).diagnostics;
      expect(
        diagnostics.some(
          (diagnostic) =>
            diagnostic.code === 'index-availability-inconclusive' ||
            diagnostic.code === 'index-availability-inventory-incomplete',
        ),
      ).toBe(true);
      expect(
        diagnostics.some(
          (diagnostic) =>
            diagnostic.code === 'index-became-invalid' ||
            diagnostic.code === 'index-became-unready',
        ),
      ).toBe(false);
    }
  });
});
