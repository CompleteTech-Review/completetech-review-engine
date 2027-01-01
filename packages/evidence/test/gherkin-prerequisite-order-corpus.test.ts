import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareGherkinStepOrderDelta,
  type GherkinStepOrderRevisionInput,
} from '../src/gherkin-step-order-delta.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

interface Observation {
  scenarioId: string;
  earlierStepId: string;
  laterStepId: string;
  affectedRequirements: string[];
}

interface CorpusCase {
  id: string;
  previous: GherkinStepOrderRevisionInput['scenarios'];
  head: GherkinStepOrderRevisionInput['scenarios'];
  expected: Observation[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/gherkin-prerequisite-order-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function sameObservation(left: Observation, right: Observation): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameObservation(label, observation));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function labelsFrom(result: ReturnType<typeof compareGherkinStepOrderDelta>): Observation[] {
  return result.inversions.map((item) => ({
    scenarioId: item.scenarioId,
    earlierStepId: item.earlierStepId,
    laterStepId: item.laterStepId,
    affectedRequirements: item.affectedRequirements.map(
      (reference) => `${reference.kind}:${reference.identifier}`,
    ),
  }));
}

function loadCorpus() {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    authorizedTargets: AuthorizedRequirementTraceTarget[];
    cases: CorpusCase[];
  };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
    'clean-insertion-lines-and-ambiguous-inherited-keyword',
    'seeded-permutation-and-neighbor-isolation',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('Gherkin prerequisite order evaluation corpus v1', () => {
  it('matches hand-authored seeded and clean labels one observation at a time', () => {
    const corpus = loadCorpus();
    const totals = { actual: [] as Observation[], expected: [] as Observation[] };

    for (const item of corpus.cases) {
      const result = compareGherkinStepOrderDelta({
        previous: {
          scenarios: item.previous,
          authorizedTargets: corpus.authorizedTargets,
          inventoryComplete: true,
        },
        head: {
          scenarios: item.head,
          authorizedTargets: corpus.authorizedTargets,
          inventoryComplete: true,
        },
      });
      const actual = labelsFrom(result);
      const measured = score(actual, item.expected);
      expect(measured.falsePositives, `${item.id}: extra observations`).toBe(0);
      expect(measured.misses, `${item.id}: missed labels`).toBe(0);
      totals.actual.push(...actual);
      totals.expected.push(...item.expected);

      if (item.id === 'seeded-permutation-and-neighbor-isolation') {
        const checkout = result.inversions.filter(
          (entry) => entry.scenarioId === 'orders:checkout',
        );
        expect(checkout).toHaveLength(3);
        expect(checkout.every((entry) => entry.affectedRequirements.length === 2)).toBe(true);
        expect(checkout.flatMap((entry) => entry.affectedRequirements)).toEqual(
          expect.arrayContaining([
            { kind: 'issue', identifier: 'north/orders#41', source: 'github-issue' },
            {
              kind: 'project_requirement',
              identifier: 'north/roadmap/REQ-8',
              source: 'github-project',
            },
          ]),
        );
        expect(checkout.flatMap((entry) => entry.affectedRequirements)).not.toContainEqual({
          kind: 'issue',
          identifier: 'north/orders#52',
          source: 'github-issue',
        });
        expect(
          result.inversions
            .filter((entry) => entry.scenarioId === 'orders:cancel')
            .every((entry) => entry.affectedRequirements.length === 1),
        ).toBe(true);
        expect(
          result.inversions.find((entry) => entry.scenarioId === 'orders:cancel')
            ?.affectedRequirements,
        ).toEqual([{ kind: 'issue', identifier: 'north/orders#52', source: 'github-issue' }]);
      }
    }

    const measured = score(totals.actual, totals.expected);
    console.info(`all: ${JSON.stringify(measured)}`);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('drops attribution quality when observations are deliberately assigned to the neighbor', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'seeded-permutation-and-neighbor-isolation',
    )!;
    const result = compareGherkinStepOrderDelta({
      previous: {
        scenarios: seeded.previous,
        authorizedTargets: corpus.authorizedTargets,
        inventoryComplete: true,
      },
      head: {
        scenarios: seeded.head,
        authorizedTargets: corpus.authorizedTargets,
        inventoryComplete: true,
      },
    });
    const scrambled = labelsFrom(result).map((observation) => ({
      ...observation,
      scenarioId:
        observation.scenarioId === 'orders:checkout' ? 'orders:cancel' : 'orders:checkout',
    }));
    const measured = score(scrambled, seeded.expected);
    expect(measured).toEqual({
      truePositives: 0,
      falsePositives: 4,
      misses: 4,
      precision: 0,
      recall: 0,
    });
  });

  it('consumes duplicate observations once', () => {
    const label: Observation = {
      scenarioId: 'orders:checkout',
      earlierStepId: 'auth',
      laterStepId: 'submit',
      affectedRequirements: ['issue:north/orders#41', 'project_requirement:north/roadmap/REQ-8'],
    };
    expect(score([label, label], [label])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
