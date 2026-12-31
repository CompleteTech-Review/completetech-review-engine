import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLockGuardCoverageGaps,
  type LockGuardCoverageGap,
  type LockGuardCoverageGapsInput,
  type LockGuardCoverageGapsReport,
} from '../src/lock-guard-coverage-gaps.js';

type GapLabel = {
  operationId: string;
  stateId: string;
  requiredLockId: string;
  siteId: string;
};
type GapLocations = {
  operationId: string;
  stateId: string;
  requiredLockId: string;
  protectedWitness: LockGuardCoverageGap['protectedWitness'];
  unprotectedSites: LockGuardCoverageGap['unprotectedSites'];
};
type CorpusCase = {
  id: string;
  input: LockGuardCoverageGapsInput;
  expectedLabels: GapLabel[];
  expectedLocations: GapLocations[];
  expectedInconclusive?: LockGuardCoverageGapsReport['inconclusive'];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/guard-gap-corpus-v1/corpus.json', import.meta.url),
);
const labelKey = (label: GapLabel) =>
  JSON.stringify([label.operationId, label.stateId, label.requiredLockId, label.siteId]);
const findingLabels = (finding: LockGuardCoverageGap): GapLabel[] =>
  finding.unprotectedSites.map(({ siteId }) => ({
    operationId: finding.operationId,
    stateId: finding.stateId,
    requiredLockId: finding.requiredLockId,
    siteId,
  }));
const findingLocations = (finding: LockGuardCoverageGap): GapLocations => ({
  operationId: finding.operationId,
  stateId: finding.stateId,
  requiredLockId: finding.requiredLockId,
  protectedWitness: finding.protectedWitness,
  unprotectedSites: finding.unprotectedSites,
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

describe('lock guard coverage gap corpus v1', () => {
  it('documents the repository-root corpus path', () => {
    const documentation = readFileSync(
      fileURLToPath(new URL('../../../docs/evaluation/guard-gap-corpus.md', import.meta.url)),
      'utf8',
    );
    expect(documentation).toContain('`fixtures/evaluation/guard-gap-corpus-v1/corpus.json`');
  });

  it('matches independent site labels, checks locations separately, and excludes unavailable cases', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      corpusId: string;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('guard-gap-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'incomplete-before-snapshot',
        'independent-states-same-coordinate',
        'moved-site-unchanged-protection',
        'multiple-sites-one-new-gap',
        'pre-existing-omission',
        'unrelated-held-lock',
        'unknown-partial-lock-set',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = compareLockGuardCoverageGaps(item.input);
      if (item.expectedInconclusive) {
        unavailableCases++;
        expect(result.findings, item.id).toEqual([]);
        expect(result.inconclusive, item.id).toEqual(item.expectedInconclusive);
        continue;
      }

      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      const labels = result.findings.flatMap(findingLabels);
      expect(labels, `${item.id}: independently authored stable site labels`).toEqual(
        item.expectedLabels,
      );
      expect(
        result.findings.map(findingLocations),
        `${item.id}: location attribution checked separately`,
      ).toEqual(item.expectedLocations);
      expected.push(...item.expectedLabels.map(labelKey));
      actual.push(...labels.map(labelKey));
    }

    const metrics = score(expected, actual);
    console.info('Lock guard gap corpus exact-site scores', { ...metrics, unavailableCases });
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(2);

    const deliberatelyWrongLabel = [...actual];
    deliberatelyWrongLabel[0] = labelKey({
      operationId: 'wrong-operation',
      stateId: 'wrong-state',
      requiredLockId: 'wrong-lock',
      siteId: 'wrong-site',
    });
    expect(score(expected, deliberatelyWrongLabel)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });
});
