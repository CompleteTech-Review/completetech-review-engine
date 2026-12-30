import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from '../src/scope-release-comparison.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(resolve('../../fixtures/evaluation/scoping-v1/corpus.json'));
const outcome = (caseId: string): ScopingReplay['cases'][number] => ({
  caseId,
  completed: true,
  rounds: 4,
  requirements: [
    { requirementId: 'r1', answerIds: ['a3'], covered: true },
    { requirementId: 'r2', answerIds: ['a4'], covered: true },
  ],
  contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
});
const replay = (): ScopingReplay => ({
  fixtureVersion: 'scoping-v1',
  cases: corpus.cases.map((item) => outcome(item.id)),
});
const request = (): ScopeReleaseComparisonInput => ({
  baselineRelease: 'release-1.2.0',
  candidateRelease: 'release-1.3.0',
  rubricId: 'scope-rubric@2.1.0',
  corpus,
  baseline: replay(),
  candidate: replay(),
  tolerance: {
    version: 1,
    maxAdverseChange: {
      contradictionsCaught: 0.1,
      requirementCoverage: 0.1,
      roundsToCompletion: 1,
    },
  },
});

describe('scoping release comparison', () => {
  it('reports both scores, denominators, signed changes, and explicit identifiers', () => {
    const input = request();
    input.candidate.cases[0]!.requirements[0]!.covered = false;
    input.candidate.cases[0]!.rounds = 5;
    const result = compareScopingReleases(input);
    expect(result).toMatchObject({
      version: 1,
      baselineRelease: 'release-1.2.0',
      candidateRelease: 'release-1.3.0',
      rubricId: 'scope-rubric@2.1.0',
      fixtureVersion: 'scoping-v1',
      metrics: {
        requirementCoverage: {
          baseline: { score: 1, numerator: 6, denominator: 6 },
          candidate: { score: 5 / 6, numerator: 5, denominator: 6 },
          result: 'regression',
        },
        contradictionsCaught: {
          baseline: { score: 1, numerator: 3, denominator: 3 },
          candidate: { score: 1, numerator: 3, denominator: 3 },
          change: 0,
          result: 'within-tolerance',
        },
        roundsToCompletion: {
          baseline: { score: 4, numerator: 12, denominator: 3 },
          candidate: { score: 13 / 3, numerator: 13, denominator: 3 },
          result: 'within-tolerance',
        },
      },
      result: 'regression',
    });
    expect(result.metrics.requirementCoverage.change).toBeCloseTo(-1 / 6);
    expect(result.metrics.roundsToCompletion.change).toBeCloseTo(1 / 3);
  });

  it('treats every exact adverse tolerance boundary as within tolerance', () => {
    const input = request();
    input.candidate.cases[0]!.contradictions[0]!.caught = false;
    input.candidate.cases[0]!.requirements[0]!.covered = false;
    input.candidate.cases.forEach((item) => (item.rounds = 5));
    input.tolerance.maxAdverseChange = {
      contradictionsCaught: 1 / 3,
      requirementCoverage: 1 / 6,
      roundsToCompletion: 1,
    };
    const result = compareScopingReleases(input);
    expect(result.metrics.contradictionsCaught.result).toBe('within-tolerance');
    expect(result.metrics.requirementCoverage.result).toBe('within-tolerance');
    expect(result.metrics.roundsToCompletion.result).toBe('within-tolerance');
    expect(result.result).toBe('within-tolerance');
  });

  it('identifies adverse changes in each requested metric', () => {
    const input = request();
    input.candidate.cases[0]!.contradictions[0]!.caught = false;
    input.candidate.cases[0]!.requirements[0]!.covered = false;
    input.candidate.cases.forEach((item) => (item.rounds = 6));
    input.tolerance.maxAdverseChange = {
      contradictionsCaught: 0,
      requirementCoverage: 0,
      roundsToCompletion: 0,
    };
    const result = compareScopingReleases(input);
    expect(result.metrics.contradictionsCaught.result).toBe('regression');
    expect(result.metrics.requirementCoverage.result).toBe('regression');
    expect(result.metrics.roundsToCompletion.result).toBe('regression');
  });

  it('is invariant to case and outcome order', () => {
    const first = compareScopingReleases(request());
    const changedOrder = request();
    changedOrder.baseline.cases.reverse();
    changedOrder.candidate.cases.reverse();
    changedOrder.baseline.cases[0]!.requirements.reverse();
    changedOrder.candidate.cases[0]!.contradictions.reverse();
    expect(compareScopingReleases(changedOrder)).toEqual(first);
  });

  it('keeps incomplete measurements visibly incomparable', () => {
    const input = request();
    input.candidate.cases[0]!.requirements.pop();
    const result = compareScopingReleases(input);
    expect(result.metrics.requirementCoverage).toMatchObject({
      baseline: { score: 1, denominator: 6 },
      candidate: { score: null, numerator: 5, denominator: 6 },
      change: null,
      result: 'incomparable',
    });
    expect(result.result).toBe('incomparable');
  });

  it('rejects mismatched fixture versions and invalid tolerance inputs', () => {
    const wrongFixture = request();
    wrongFixture.candidate.fixtureVersion = 'other';
    expect(() => compareScopingReleases(wrongFixture)).toThrow('Invalid scoping replay');
    const badTolerance = request();
    badTolerance.tolerance.maxAdverseChange.requirementCoverage = -0.1;
    expect(() => compareScopingReleases(badTolerance)).toThrow(
      'Invalid scoping release comparison',
    );
  });
});
