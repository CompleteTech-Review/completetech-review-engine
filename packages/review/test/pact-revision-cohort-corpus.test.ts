import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluatePactInteractionVerification,
  type PactInteractionVerificationInput,
} from '../src/pact-interaction-verification.js';

type FindingLabel = { id: string; evidenceLevel: string };
type RecordLabel = {
  id: string;
  classification: string;
  matchedFindingId: string | null;
};
type CorpusCase = {
  id: string;
  findings: PactInteractionVerificationInput['findings'];
  associations: PactInteractionVerificationInput['associations'];
  results: PactInteractionVerificationInput['results'];
  expectedRecords: RecordLabel[];
  expectedFindings: FindingLabel[];
};
type Corpus = {
  version: number;
  scope: PactInteractionVerificationInput['scope'];
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/pact-revision-cohort-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'mismatch-on-first-interaction',
  'mismatch-moves-on-successive-revision',
  'old-failure-followed-by-clean-revision',
  'same-description-distinct-consumers',
  'pending-and-setup-failure-do-not-promote',
];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replay(corpus: Corpus, item: CorpusCase, reverse = false) {
  const results = reverse ? [...item.results].reverse() : item.results;
  const evaluated = evaluatePactInteractionVerification({
    scope: corpus.scope,
    complete: true,
    attestation: { scopeVerified: true, executionVerified: true },
    findings: item.findings,
    associations: item.associations.map((association) => ({ ...corpus.scope, ...association })),
    results: results.map((result) => ({ ...corpus.scope, ...result })),
  });
  return {
    records: evaluated.records
      .map(({ id, classification, matchedFindingId }) => ({ id, classification, matchedFindingId }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    findings: evaluated.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
  };
}

function verifiedPairs(records: readonly RecordLabel[]) {
  return records
    .filter(({ classification }) => classification === 'verified_response_mismatch')
    .map(({ id, matchedFindingId }) => `${id}\u0000${matchedFindingId}`);
}

function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length === 0 ? null : truePositives / actual.length,
    recall: expected.length === 0 ? null : truePositives / expected.length,
  };
}

describe('Pact revision cohort corpus v1', () => {
  it('pins associations and evidence levels across the complete synthetic inventory', () => {
    const corpus = loadCorpus();
    const expectedPairs: string[] = [];
    const actualPairs: string[] = [];
    let caseTruePositives = 0;
    let caseFalsePositives = 0;
    let caseFalseNegatives = 0;

    for (const item of corpus.cases) {
      const actual = replay(corpus, item);
      expect(actual.records, `${item.id}: classifications and associations`).toEqual(
        [...item.expectedRecords].sort((left, right) => left.id.localeCompare(right.id)),
      );
      expect(actual.findings, `${item.id}: evidence levels`).toEqual(item.expectedFindings);

      const expected = verifiedPairs(item.expectedRecords);
      const measured = score(verifiedPairs(actual.records), expected);
      expectedPairs.push(...expected);
      actualPairs.push(...verifiedPairs(actual.records));
      const expectedCase = expected.length > 0;
      const actualCase = verifiedPairs(actual.records).length > 0;
      if (expectedCase && actualCase) caseTruePositives++;
      else if (actualCase) caseFalsePositives++;
      else if (expectedCase) caseFalseNegatives++;
      expect(measured.extras, `${item.id}: extra finding attributions`).toBe(0);
      expect(measured.misses, `${item.id}: missed finding attributions`).toBe(0);
    }

    const findingScore = score(actualPairs, expectedPairs);
    const casePrecision = caseTruePositives / (caseTruePositives + caseFalsePositives);
    const caseRecall = caseTruePositives / (caseTruePositives + caseFalseNegatives);
    console.info('Pact revision cohort synthetic scores', {
      cases: {
        truePositives: caseTruePositives,
        falsePositives: caseFalsePositives,
        falseNegatives: caseFalseNegatives,
        precision: casePrecision,
        recall: caseRecall,
      },
      findings: findingScore,
    });
    expect({ caseTruePositives, caseFalsePositives, caseFalseNegatives }).toEqual({
      caseTruePositives: 4,
      caseFalsePositives: 0,
      caseFalseNegatives: 0,
    });
    expect(findingScore).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('is invariant to inventory order and detects a swapped finding attribution', () => {
    const corpus = loadCorpus();
    const forward = corpus.cases.map((item) => [item.id, replay(corpus, item)] as const);
    const reversed = [...corpus.cases]
      .reverse()
      .map((item) => [item.id, replay(corpus, item, true)] as const);
    expect(new Map(reversed)).toEqual(new Map([...forward].reverse()));

    const item = corpus.cases.find(({ id }) => id === 'mismatch-on-first-interaction')!;
    const actual = replay(corpus, item).records;
    const wrongAttribution = item.expectedRecords.map((record) =>
      record.id === 'r1-get-item' ? { ...record, matchedFindingId: 'finding-beta' } : record,
    );
    expect(score(verifiedPairs(actual), verifiedPairs(wrongAttribution))).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
