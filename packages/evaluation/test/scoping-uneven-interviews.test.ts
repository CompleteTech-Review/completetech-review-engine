import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareScopingReleases } from '../src/scope-release-comparison.js';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { scoreScopingReplay, type ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(resolve('test/fixtures/uneven-interviews.json'));

function replay(candidate = false): ScopingReplay {
  const rounds = new Map([
    ['clinic-intake', candidate ? 3 : 2],
    ['garden-supply', candidate ? 5 : 4],
    ['trail-map', candidate ? 4 : 3],
  ]);
  return {
    fixtureVersion: 'scoping-v1',
    cases: corpus.cases.map((item) => ({
      caseId: item.id,
      completed: true,
      rounds: rounds.get(item.id)!,
      requirements: item.requirements.map((requirement) => ({
        requirementId: requirement.id,
        answerIds: [...requirement.answerIds],
        covered: !(candidate && item.id === 'clinic-intake' && requirement.id === 'r2'),
      })),
      contradictions: item.contradictions.map((contradiction) => ({
        contradictionId: contradiction.id,
        answerIds: [...contradiction.answerIds],
        caught: !(candidate && item.id === 'garden-supply'),
      })),
    })),
  };
}

describe('uneven synthetic scoping interviews', () => {
  it('loads uneven case-local labels and checks replay and release arithmetic', () => {
    expect(corpus.cases.map((item) => item.requirements.length)).toEqual([3, 2, 1]);
    expect(corpus.cases.map((item) => item.contradictions.length)).toEqual([1, 1, 0]);
    expect(corpus.cases[0]!.requirements[0]!.answerIds).toEqual(['a1', 'a2', 'a3']);
    expect(corpus.cases.map((item) => item.requirements[0]!.id)).toEqual(['r1', 'r1', 'r1']);
    expect(corpus.cases.map((item) => item.answers[0]!.id)).toEqual(['a1', 'a1', 'a1']);
    expect(corpus.cases[0]!.contradictions[0]).toMatchObject({
      answerIds: ['a1', 'a2'],
      resolutionAnswerId: 'a3',
    });

    const baseline = scoreScopingReplay(corpus, replay());
    const candidateReplay = replay(true);
    const candidate = scoreScopingReplay(corpus, candidateReplay);
    expect(baseline.aggregate).toMatchObject({
      status: 'complete',
      requirementsCovered: 6,
      requirementsExpected: 6,
      requirementCoverage: 6 / 6,
      contradictionsCount: 2,
      contradictionsExpected: 2,
      contradictionsCaught: 2 / 2,
      meanRoundsToCompletion: (2 + 4 + 3) / 3,
    });
    expect(candidate.cases[0]).toMatchObject({
      requirementsCovered: 2,
      requirementsExpected: 3,
      requirementCoverage: 2 / 3,
    });
    expect(candidate.cases[1]).toMatchObject({
      contradictionsCount: 0,
      contradictionsExpected: 1,
      contradictionsCaught: 0,
    });
    expect(candidate.cases[2]).toMatchObject({
      contradictionsCount: 0,
      contradictionsExpected: 0,
      contradictionsCaught: null,
    });
    expect(candidate.aggregate).toMatchObject({
      status: 'complete',
      requirementsCovered: 5,
      requirementsExpected: 6,
      requirementCoverage: 5 / 6,
      contradictionsCount: 1,
      contradictionsExpected: 2,
      contradictionsCaught: 1 / 2,
      meanRoundsToCompletion: (3 + 5 + 4) / 3,
    });

    const comparison = compareScopingReleases({
      baselineRelease: 'synthetic-baseline',
      candidateRelease: 'synthetic-candidate',
      rubricId: 'synthetic-scoping-rubric@1.0.0',
      corpus,
      baseline: replay(),
      candidate: candidateReplay,
      tolerance: {
        version: 1,
        maxAdverseChange: {
          contradictionsCaught: 0,
          requirementCoverage: 0,
          roundsToCompletion: 0,
        },
      },
    });
    expect(comparison.metrics.requirementCoverage).toMatchObject({
      baseline: { numerator: 6, denominator: 6, score: 1 },
      candidate: { numerator: 5, denominator: 6, score: 5 / 6 },
      result: 'regression',
    });
    expect(comparison.metrics.requirementCoverage.change).toBeCloseTo(-1 / 6);
    expect(comparison.metrics.contradictionsCaught).toMatchObject({
      baseline: { numerator: 2, denominator: 2, score: 1 },
      candidate: { numerator: 1, denominator: 2, score: 1 / 2 },
      change: -1 / 2,
      result: 'regression',
    });
    expect(comparison.metrics.roundsToCompletion).toMatchObject({
      baseline: { numerator: 9, denominator: 3, score: 3 },
      candidate: { numerator: 12, denominator: 3, score: 4 },
      change: 1,
      result: 'regression',
    });
    expect(comparison.result).toBe('regression');
  });

  it('rejects missing answer attribution and reports incomplete follow-up as incomparable', () => {
    const missingAttribution = replay();
    missingAttribution.cases[0]!.requirements[0]!.answerIds = [];
    expect(() => scoreScopingReplay(corpus, missingAttribution)).toThrow('Invalid scoping replay');

    const incomplete = replay(true);
    incomplete.cases[1]!.requirements.pop();
    const scored = scoreScopingReplay(corpus, incomplete);
    expect(scored.cases[1]).toMatchObject({
      status: 'incomplete',
      requirementsCovered: 1,
      requirementsExpected: 2,
      requirementCoverage: null,
      roundsToCompletion: null,
    });
    expect(scored.aggregate).toMatchObject({
      status: 'incomplete',
      requirementsCovered: 4,
      requirementsExpected: 6,
      requirementCoverage: null,
      contradictionsCaught: null,
      meanRoundsToCompletion: null,
    });
    const comparison = compareScopingReleases({
      baselineRelease: 'synthetic-baseline',
      candidateRelease: 'synthetic-candidate-incomplete',
      rubricId: 'synthetic-scoping-rubric@1.0.0',
      corpus,
      baseline: replay(),
      candidate: incomplete,
      tolerance: {
        version: 1,
        maxAdverseChange: {
          contradictionsCaught: 0,
          requirementCoverage: 0,
          roundsToCompletion: 0,
        },
      },
    });
    expect(comparison.metrics.requirementCoverage).toMatchObject({
      candidate: { numerator: 4, denominator: 6, score: null },
      change: null,
      result: 'incomparable',
    });
    expect(comparison.result).toBe('incomparable');
  });
});
