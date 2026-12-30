import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareSharedStateLockCoverage,
  type NewlyUnprotectedSharedStatePair,
  type SharedStateAccessSnapshot,
} from '../src/shared-state-lock-coverage.js';

type Label = {
  stateId: string;
  siteIds: readonly [string, string];
};
type CorpusCase = {
  id: string;
  before: SharedStateAccessSnapshot;
  after: SharedStateAccessSnapshot;
  expected: Label[];
  expectedHeadLocations: NewlyUnprotectedSharedStatePair['locations'][];
  unavailable: boolean;
  unavailableSiteIds?: readonly [string, string];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/shared-lock-corpus-v1/corpus.json', import.meta.url),
);
const labelKey = (label: Label) => JSON.stringify([label.stateId, ...label.siteIds]);
const findingLabel = (finding: NewlyUnprotectedSharedStatePair): Label => ({
  stateId: finding.stateId,
  siteIds: finding.siteIds,
});

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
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

describe('shared-state lock comparison corpus v1', () => {
  it('matches independently authored state and site-pair labels and head locations', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'corrected-head',
        'lost-common-lock',
        'retained-protecting-lock',
        'same-name-separate-storage',
        'shared-writer-pairs',
        'two-readers',
        'unknown-lock-coverage',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = compareSharedStateLockCoverage({ before: item.before, after: item.after });
      if (item.unavailable) {
        unavailableCases++;
        expect(result.findings, item.id).toEqual([]);
        expect(result.inconclusive, item.id).toEqual([
          {
            siteIds: item.unavailableSiteIds,
            reason: 'unknown-lock-coverage',
          },
        ]);
        continue;
      }

      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(result.findings.map(findingLabel), item.id).toEqual(item.expected);
      expect(
        result.findings.map(({ locations }) => locations),
        `${item.id}: independently authored head locations`,
      ).toEqual(item.expectedHeadLocations);
      expected.push(...item.expected.map(labelKey));
      actual.push(...result.findings.map((finding) => labelKey(findingLabel(finding))));
    }

    const metrics = score(expected, actual);
    console.info('Shared-state lock corpus exact-pair scores', { ...metrics, unavailableCases });
    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(1);

    const deliberatelyWrongLabel = [...actual];
    deliberatelyWrongLabel[0] = labelKey({
      stateId: 'wrong-storage',
      siteIds: ['reader-site', 'writer-site'],
    });
    expect(score(expected, deliberatelyWrongLabel)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
