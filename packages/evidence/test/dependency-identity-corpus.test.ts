import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewInput,
  type NormalizedDependencyReviewDelta,
} from '../src/dependency-review-delta.js';

type ChangeLabel = NormalizedDependencyReviewDelta['changes'][number];

type CorpusCase = {
  id: string;
  description: string;
  trusted: DependencyReviewBinding;
  input: DependencyReviewInput;
  expectedOutcome: 'delta' | 'partial' | 'reject';
  expectedError?: string;
  unavailable: boolean;
  expectedChanges: ChangeLabel[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/dependency-identity-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const tupleKey = (change: ChangeLabel) =>
  JSON.stringify([
    change.ecosystem,
    change.packageName,
    change.manifest,
    change.action,
    change.version,
    change.source,
  ]);

function isCleanResult(result: NormalizedDependencyReviewDelta): boolean {
  return result.complete && result.changes.length === 0;
}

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

describe('dependency identity corpus v1', () => {
  it('verifies exact tuple labels, conflict rejection, partial inventories, and complete-case scores', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };

    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'complete-clean-empty',
        'different-revisions-mixed-row',
        'different-revisions-stale-envelope',
        'exact-duplicates-collapse',
        'partial-inventory-empty',
        'partial-inventory-visible-changes',
        'same-name-distinct-ecosystems',
        'scoped-multi-manifest',
        'shuffled-rows-deterministic',
        'source-conflict-same-identity',
      ].sort(),
    );

    const expectedTuples: string[] = [];
    const observedTuples: string[] = [];
    let rejectedCases = 0;
    let partialCases = 0;
    let cleanCases = 0;

    for (const item of corpus.cases) {
      if (item.expectedOutcome === 'reject') {
        expect(item.unavailable, item.id).toBe(true);
        expect(item.expectedChanges, item.id).toEqual([]);
        let produced: NormalizedDependencyReviewDelta | undefined;
        let caught: unknown;
        try {
          produced = normalizeDependencyReviewDelta(item.trusted, item.input);
        } catch (error) {
          caught = error;
        }
        expect(produced, `${item.id}: must not produce a usable delta`).toBeUndefined();
        expect(caught, item.id).toBeInstanceOf(Error);
        expect((caught as Error).message, item.id).toBe(item.expectedError);
        rejectedCases++;
        continue;
      }

      const result = normalizeDependencyReviewDelta(item.trusted, item.input);
      expect(result.validatorVersion, item.id).toBe(DEPENDENCY_REVIEW_DELTA_VERSION);
      expect(result.binding, item.id).toEqual(item.trusted);
      expect(Object.isFrozen(result), item.id).toBe(true);
      expect(Object.isFrozen(result.changes), item.id).toBe(true);

      const reversed = normalizeDependencyReviewDelta(item.trusted, {
        ...item.input,
        changes: [...item.input.changes].reverse(),
      });
      expect(reversed, `${item.id}: reversed replay must match`).toEqual(result);

      if (item.expectedOutcome === 'partial') {
        expect(item.unavailable, item.id).toBe(true);
        expect(result.complete, item.id).toBe(false);
        expect(isCleanResult(result), `${item.id}: incomplete never counts as clean`).toBe(false);
        expect(result.changes, item.id).toEqual(item.expectedChanges);
        expect(result.changes.map(tupleKey), item.id).toEqual(item.expectedChanges.map(tupleKey));
        partialCases++;
        continue;
      }

      expect(item.unavailable, item.id).toBe(false);
      expect(result.complete, item.id).toBe(true);
      if (isCleanResult(result)) cleanCases++;

      const independentlyAuthored = item.expectedChanges.map(tupleKey);
      const observed = result.changes.map(tupleKey);
      expect(observed, `${item.id}: exact full tuples`).toEqual(independentlyAuthored);
      expect(score(independentlyAuthored, observed), item.id).toEqual({
        truePositives: independentlyAuthored.length,
        falsePositives: 0,
        misses: 0,
        precision: independentlyAuthored.length ? 1 : null,
        recall: independentlyAuthored.length ? 1 : null,
      });

      expectedTuples.push(...independentlyAuthored);
      observedTuples.push(...observed);
    }

    const unavailableCases = rejectedCases + partialCases;
    const metrics = score(expectedTuples, observedTuples);
    console.info('Dependency identity corpus exact-tuple scores', {
      ...metrics,
      completeCases: corpus.cases.length - unavailableCases,
      cleanCases,
      unavailableCases,
      rejectedCases,
      partialCases,
    });

    expect(cleanCases).toBe(1);
    expect(unavailableCases).toBe(5);
    expect(rejectedCases).toBe(3);
    expect(partialCases).toBe(2);
    expect(metrics).toEqual({
      truePositives: 13,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const deliberatelyWrongLabel = [...observedTuples];
    deliberatelyWrongLabel[0] = tupleKey({
      ecosystem: 'rubygems',
      packageName: '@aurora/ui-kit',
      manifest: 'apps/admin/package-lock.json',
      action: 'added',
      version: '2.1.0',
      source: 'lockfile-diff',
    });
    expect(score(expectedTuples, deliberatelyWrongLabel)).toEqual({
      truePositives: 12,
      falsePositives: 1,
      misses: 1,
      precision: 12 / 13,
      recall: 12 / 13,
    });
  });

  it('rejects a deliberately wrong label in exact tuple matching', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    const scoped = corpus.cases.find((item) => item.id === 'scoped-multi-manifest');
    expect(scoped).toBeDefined();
    if (!scoped) return;

    const result = normalizeDependencyReviewDelta(scoped.trusted, scoped.input);
    const wrongExpected = scoped.expectedChanges.map((change, index) =>
      index === 0 ? { ...change, source: 'wrong-source' } : change,
    );
    expect(result.changes).not.toEqual(wrongExpected);
    expect(score(wrongExpected.map(tupleKey), result.changes.map(tupleKey))).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });
});
