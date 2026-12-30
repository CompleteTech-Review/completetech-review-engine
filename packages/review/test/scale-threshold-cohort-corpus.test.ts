import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessScaleArchitectStressAssertions as assess } from '../src/scale-stress-assertions.js';

type Observation = {
  scenarioId: string;
  runStatus?: 'completed' | 'failed' | 'aborted';
  thresholdOutcome: 'failed' | 'passed' | 'inconclusive';
  evidenceRef: string;
};
type Case = {
  id: string;
  finding: { id: string; scenarioId: string; metricId: string; thresholdId: string };
  observations: Observation[];
  complete: boolean;
  expected: { availability: 'known' | 'unknown'; promoted: boolean; references: string[] };
};
type Corpus = {
  version: number;
  scope: { installationId: number; repositoryId: number; headSha: string };
  cases: Case[];
};
type Identity = { caseId: string; findingId: string };
type Reference = Identity & { evidenceRef: string };
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/scale-threshold-cohort-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function identityKey(identity: Identity) {
  return JSON.stringify([identity.caseId, identity.findingId]);
}

function score<T>(expected: T[], actual: T[], key: (item: T) => string): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) falsePositives++;
    else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses),
  };
}

function observe(entry: Case, observations = entry.observations) {
  const { scope } = corpus;
  return assess({
    scope,
    finding: {
      id: entry.finding.id,
      headSha: scope.headSha,
      evidenceLevel: 'model_inferred',
      assertion: {
        scenarioId: entry.finding.scenarioId,
        metricId: entry.finding.metricId,
        thresholdId: entry.finding.thresholdId,
      },
    },
    observations: observations.map((item) => ({
      ...scope,
      findingId: entry.finding.id,
      scenarioId: item.scenarioId,
      metricId: entry.finding.metricId,
      thresholdId: entry.finding.thresholdId,
      executionVerified: true,
      outcomeVerified: true,
      runStatus: item.runStatus ?? 'completed',
      thresholdOutcome: item.thresholdOutcome,
      evidenceRef: item.evidenceRef,
    })),
    complete: entry.complete,
  });
}

function evaluate(cases: Case[]) {
  const expectedPromotions: Identity[] = [];
  const actualPromotions: Identity[] = [];
  const expectedReferences: Reference[] = [];
  const actualReferences: Reference[] = [];
  const availability: { caseId: string; actual: string; expected: string }[] = [];
  for (const entry of cases) {
    const result = observe(entry);
    const id = { caseId: entry.id, findingId: entry.finding.id };
    availability.push({
      caseId: entry.id,
      actual: result.card.includes('availability is unknown') ? 'unknown' : 'known',
      expected: entry.expected.availability,
    });
    if (entry.expected.promoted) expectedPromotions.push(id);
    if (result.evidenceLevel === 'test_reproduced') actualPromotions.push(id);
    expectedReferences.push(
      ...entry.expected.references.map((evidenceRef) => ({ ...id, evidenceRef })),
    );
    actualReferences.push(...result.evidenceRefs.map((evidenceRef) => ({ ...id, evidenceRef })));
  }
  return {
    availability,
    promotion: score(expectedPromotions, actualPromotions, identityKey),
    references: score(expectedReferences, actualReferences, (item) =>
      JSON.stringify([item.caseId, item.findingId, item.evidenceRef]),
    ),
  };
}

describe('ScaleArchitect stress assertion synthetic cohort v1', () => {
  it('matches independently labeled availability, promoted findings and exact references', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
    const result = evaluate(corpus.cases);
    expect(result.availability.every(({ actual, expected }) => actual === expected)).toBe(true);
    expect(result.promotion).toMatchObject({
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.references).toMatchObject({
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.promotion.truePositives).toBeGreaterThan(0);
    expect(result.references.truePositives).toBeGreaterThan(0);
  });

  it('keeps the failure count constant while a breach moves to another grid scenario', () => {
    const [original, moved] = corpus.cases;
    expect(original).toBeDefined();
    expect(moved).toBeDefined();
    const failedCount = (entry: Case) =>
      entry.observations.filter((item) => item.thresholdOutcome === 'failed').length;
    expect(failedCount(original!)).toBe(failedCount(moved!));
    expect(observe(original!).evidenceLevel).toBe('test_reproduced');
    expect(observe(moved!).evidenceLevel).toBe('model_inferred');
  });

  it('detects a mistaken case and finding identity swap', () => {
    const changed = structuredClone(corpus.cases);
    const first = changed[0]!;
    const second = changed[1]!;
    [first.expected.promoted, second.expected.promoted] = [
      second.expected.promoted,
      first.expected.promoted,
    ];
    [first.expected.references, second.expected.references] = [
      second.expected.references,
      first.expected.references,
    ];
    const result = evaluate(changed);
    expect(result.promotion).toMatchObject({
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(result.references.falsePositives).toBeGreaterThan(0);
    expect(result.references.misses).toBeGreaterThan(0);
  });

  it('is independent of case and observation ordering for equivalent inputs', () => {
    const forward = corpus.cases.map((entry) => observe(entry));
    const reversed = [...corpus.cases]
      .reverse()
      .map((entry) => observe(entry, [...entry.observations].reverse()));
    expect(reversed.reverse()).toEqual(forward);
  });
});
