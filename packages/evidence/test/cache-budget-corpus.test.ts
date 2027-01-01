import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewCacheCapacity,
  type CacheCapacityObservation,
} from '../src/cache-capacity-review.js';

type CorpusCase = {
  readonly id: string;
  readonly description: string;
  readonly input: Parameters<typeof reviewCacheCapacity>[0];
};

type ExcessLabel = {
  readonly environment: string;
  readonly resource: string;
};

type ExpectedObservation = Omit<CacheCapacityObservation, 'evidenceLevel'>;

type ExpectedCase = {
  readonly id: string;
  readonly kind: 'excess' | 'exact-boundary' | 'clean' | 'corrected' | 'unavailable';
  readonly expectedExcess: readonly ExcessLabel[];
  readonly expectedObservations: readonly ExpectedObservation[];
};

type VersionedCorpus<T> = {
  readonly version: number;
  readonly cases: readonly T[];
};

const UNAVAILABLE_CODES = new Set<CacheCapacityObservation['code']>([
  'missing-declaration',
  'missing-requirement',
  'limit-not-comparable',
  'conflicting-declarations',
  'conflicting-requirements',
  'invalid-declared-limit',
  'invalid-required-budget',
]);

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cache-budget-corpus-v1/corpus.json', import.meta.url),
);
const expectedPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cache-budget-corpus-v1/expected.json', import.meta.url),
);

const labelKey = (label: ExcessLabel) => JSON.stringify([label.environment, label.resource]);
const observationKey = (observation: Omit<ExpectedObservation, 'sources'>) =>
  JSON.stringify([
    observation.code,
    observation.environment,
    observation.resource,
    observation.declaredBytes ?? null,
    observation.requiredBytes ?? null,
  ]);
const sourcesKey = (sources: CacheCapacityObservation['sources']) => JSON.stringify(sources);

function assertUniqueCaseIds(ids: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(`duplicate case id in ${label}: ${id}`);
    }
    seen.add(id);
  }
}

function alignCases(
  corpus: VersionedCorpus<CorpusCase>,
  expected: VersionedCorpus<ExpectedCase>,
): Array<{ fixture: CorpusCase; label: ExpectedCase }> {
  if (corpus.version !== 1 || expected.version !== 1) {
    throw new Error('unsupported cache budget corpus version');
  }
  assertUniqueCaseIds(
    corpus.cases.map(({ id }) => id),
    'corpus',
  );
  assertUniqueCaseIds(
    expected.cases.map(({ id }) => id),
    'expected',
  );

  const labelById = new Map(expected.cases.map((item) => [item.id, item]));
  const corpusIds = new Set(corpus.cases.map(({ id }) => id));

  for (const id of corpusIds) {
    if (!labelById.has(id)) {
      throw new Error(`missing expected label for case id: ${id}`);
    }
  }
  for (const item of expected.cases) {
    if (!corpusIds.has(item.id)) {
      throw new Error(`missing corpus fixture for case id: ${item.id}`);
    }
  }

  return corpus.cases.map((fixture) => ({
    fixture,
    label: labelById.get(fixture.id)!,
  }));
}

function scoreExactOnce(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function withoutSources(observation: CacheCapacityObservation | ExpectedObservation) {
  const { sources: _sources, ...rest } = observation;
  if ('evidenceLevel' in rest) {
    const { evidenceLevel: _evidenceLevel, ...withoutEvidence } = rest;
    return withoutEvidence;
  }
  return rest;
}

describe('ScaleArchitect cache budget corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as VersionedCorpus<CorpusCase>;
  const expected = JSON.parse(readFileSync(expectedPath, 'utf8')) as VersionedCorpus<ExpectedCase>;

  it('rejects missing or repeated case IDs between corpus fixtures and expected labels', () => {
    expect(() =>
      alignCases({ version: 1, cases: [...corpus.cases, corpus.cases[0]!] }, expected),
    ).toThrow(/duplicate case id in corpus/);

    expect(() =>
      alignCases(corpus, { version: 1, cases: [...expected.cases, expected.cases[0]!] }),
    ).toThrow(/duplicate case id in expected/);

    expect(() => alignCases(corpus, { version: 1, cases: expected.cases.slice(1) })).toThrow(
      /missing expected label for case id/,
    );

    expect(() => alignCases({ version: 1, cases: corpus.cases.slice(1) }, expected)).toThrow(
      /missing corpus fixture for case id/,
    );
  });

  it('replays every versioned fixture, separates expected labels from results, and reports precision, recall, and unscored cases', () => {
    const aligned = alignCases(corpus, expected);
    const expectedExcessKeys: string[] = [];
    const actualExcessKeys: string[] = [];
    const unscoredCases: string[] = [];
    let definiteComparisonCount = 0;

    for (const { fixture, label } of aligned) {
      const result = reviewCacheCapacity(fixture.input);

      for (const observation of result.observations) {
        expect(observation.evidenceLevel, `${fixture.id}:${observation.code}`).toBe(
          'model_inferred',
        );
        if (observation.code === 'over-budget' || observation.code === 'exact-budget') {
          definiteComparisonCount++;
        }
      }

      const expectedObsKeys = label.expectedObservations.map((obs) =>
        observationKey(withoutSources(obs)),
      );
      const actualObsKeys = result.observations.map((obs) => observationKey(withoutSources(obs)));
      expect(
        scoreExactOnce(expectedObsKeys, actualObsKeys),
        `${fixture.id}: exact observations`,
      ).toEqual({
        truePositives: expectedObsKeys.length,
        falsePositives: 0,
        misses: 0,
        precision: expectedObsKeys.length ? 1 : null,
        recall: expectedObsKeys.length ? 1 : null,
      });

      const expectedSources = label.expectedObservations.map((obs) => sourcesKey(obs.sources));
      const actualSources = result.observations.map((obs) => sourcesKey(obs.sources));
      expect(
        scoreExactOnce(expectedSources, actualSources),
        `${fixture.id}: source coordinates`,
      ).toEqual({
        truePositives: expectedSources.length,
        falsePositives: 0,
        misses: 0,
        precision: expectedSources.length ? 1 : null,
        recall: expectedSources.length ? 1 : null,
      });

      const hasUnavailable = result.observations.some((obs) => UNAVAILABLE_CODES.has(obs.code));
      if (label.kind === 'unavailable') {
        expect(hasUnavailable, `${fixture.id}: expected unavailable observation`).toBe(true);
        unscoredCases.push(fixture.id);
        continue;
      }

      expect(hasUnavailable, `${fixture.id}: unexpected unavailable observation`).toBe(false);
      expectedExcessKeys.push(...label.expectedExcess.map(labelKey));
      actualExcessKeys.push(
        ...result.observations
          .filter((obs) => obs.code === 'over-budget')
          .map(({ environment, resource }) => labelKey({ environment, resource })),
      );
    }

    const metrics = scoreExactOnce(expectedExcessKeys, actualExcessKeys);
    console.info('Cache budget corpus excess scores', {
      ...metrics,
      unscoredCases: unscoredCases.length,
      unscoredCaseIds: unscoredCases,
      definiteComparisonCount,
    });

    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscoredCases.sort()).toEqual(
      ['conflicting-budgets', 'missing-declaration', 'unknown-limit'].sort(),
    );
    expect(definiteComparisonCount).toBe(5);
  });

  it('detects wrong labels and scores duplicate actual matches only once', () => {
    const expectedLabels = [
      labelKey({ environment: 'prod', resource: 'session-cache' }),
      labelKey({ environment: 'prod', resource: 'catalog-cache' }),
    ];

    const wrongEnvironment = [
      labelKey({ environment: 'staging', resource: 'session-cache' }),
      labelKey({ environment: 'prod', resource: 'catalog-cache' }),
    ];
    expect(scoreExactOnce(expectedLabels, wrongEnvironment)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });

    const duplicatedMatch = [
      labelKey({ environment: 'prod', resource: 'session-cache' }),
      labelKey({ environment: 'prod', resource: 'session-cache' }),
      labelKey({ environment: 'prod', resource: 'catalog-cache' }),
    ];
    expect(scoreExactOnce(expectedLabels, duplicatedMatch)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
