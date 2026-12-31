import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleases } from '../src/scope-release-comparison.js';
import { scoreScopingReplay, type ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(
  resolve('../../fixtures/evaluation/scoping-multiple-resolutions/corpus.json'),
);
const expectedSupports = {
  'analytics-platform': {
    requirements: [['a5'], ['a5'], ['a6']],
    contradictions: [
      ['a1', 'a2'],
      ['a3', 'a4'],
    ],
  },
  'field-research-app': {
    requirements: [['a5', 'a6'], ['a5'], ['a6']],
    contradictions: [
      ['a1', 'a2'],
      ['a3', 'a4'],
    ],
  },
  'records-archive': {
    requirements: [['a5'], ['a5'], ['a6']],
    contradictions: [
      ['a1', 'a2'],
      ['a3', 'a4'],
    ],
  },
};

function replay(): ScopingReplay {
  return {
    fixtureVersion: 'scoping-v1',
    cases: corpus.cases.map((item) => ({
      caseId: item.id,
      completed: true,
      rounds: 4,
      requirements: item.requirements.map((entry) => ({
        requirementId: entry.id,
        answerIds: [...entry.answerIds],
        covered: true,
      })),
      contradictions: item.contradictions.map((entry) => ({
        contradictionId: entry.id,
        answerIds: [...entry.answerIds],
        caught: true,
      })),
    })),
  };
}

function comparison(): Parameters<typeof compareScopingReleases>[0] {
  return {
    baselineRelease: 'synthetic-baseline',
    candidateRelease: 'synthetic-candidate',
    rubricId: 'fictional-scoping-rubric@1.0.0',
    corpus,
    baseline: replay(),
    candidate: replay(),
    tolerance: {
      version: 1,
      maxAdverseChange: {
        contradictionsCaught: 0.1,
        requirementCoverage: 0,
        roundsToCompletion: 0.5,
      },
    },
  };
}

describe('scoping multiple resolutions fixture', () => {
  it('loads independent labels across three project types with overlapping resolutions', () => {
    expect(corpus.cases.map((item) => item.id)).toEqual([
      'analytics-platform',
      'field-research-app',
      'records-archive',
    ]);
    expect(corpus.cases.map((item) => item.project)).toHaveLength(3);
    for (const item of corpus.cases) {
      const expected = expectedSupports[item.id as keyof typeof expectedSupports];
      expect(item.requirements.map((entry) => entry.answerIds)).toEqual(expected.requirements);
      expect(item.contradictions.map((entry) => entry.answerIds)).toEqual(expected.contradictions);
      expect(item.contradictions.map((entry) => entry.resolutionAnswerId)).toEqual(['a5', 'a5']);
      expect(item.answers.map((entry) => entry.rubric)).toEqual(
        Array(6).fill(
          item.id === 'analytics-platform'
            ? 'api-shield-interview-rubric@0.1.0'
            : item.id === 'field-research-app'
              ? 'frontend-forge-interview-rubric@0.1.0'
              : 'data-steward-interview-rubric@0.1.0',
        ),
      );
    }
    expect(corpus.cases[0]!.requirements[0]!.answerIds).toEqual(
      corpus.cases[0]!.requirements[1]!.answerIds,
    );
    expect(corpus.cases[0]!.requirements[0]!.answerIds).not.toEqual(
      corpus.cases[1]!.requirements[0]!.answerIds,
    );
  });

  it('rejects reused local IDs when support sets are swapped across cases', () => {
    const input = replay();
    const first = input.cases.find((item) => item.caseId === 'analytics-platform')!;
    const second = input.cases.find((item) => item.caseId === 'records-archive')!;
    first.requirements[0]!.answerIds = ['a6'];
    second.requirements[2]!.answerIds = ['a5'];
    expect(() => scoreScopingReplay(corpus, input)).toThrow('Invalid scoping replay');

    const contradictions = replay();
    const caseInput = contradictions.cases.find((item) => item.caseId === 'analytics-platform')!;
    caseInput.contradictions[0]!.answerIds = ['a3', 'a4'];
    expect(() => scoreScopingReplay(corpus, contradictions)).toThrow('Invalid scoping replay');
  });

  it('shows one missed contradiction with full requirement coverage and more rounds', () => {
    const input = comparison();
    const target = input.candidate.cases.find((item) => item.caseId === 'records-archive')!;
    target.contradictions.find((item) => item.contradictionId === 'c2')!.caught = false;
    target.rounds = 6;
    const result = compareScopingReleases(input);
    expect(result.metrics.requirementCoverage).toMatchObject({
      baseline: { numerator: 9, denominator: 9, score: 1 },
      candidate: { numerator: 9, denominator: 9, score: 1 },
      change: 0,
      result: 'within-tolerance',
    });
    expect(result.metrics.contradictionsCaught).toMatchObject({
      baseline: { numerator: 6, denominator: 6, score: 1 },
      candidate: { numerator: 5, denominator: 6, score: 5 / 6 },
      result: 'regression',
    });
    expect(result.metrics.roundsToCompletion).toMatchObject({
      baseline: { score: 4, numerator: 12, denominator: 3 },
      candidate: { score: 14 / 3, numerator: 14, denominator: 3 },
      result: 'regression',
    });
    expect(result.result).toBe('regression');
  });

  it('marks a replay that omits a contradiction outcome incomplete and incomparable', () => {
    const input = comparison();
    const target = input.candidate.cases.find((item) => item.caseId === 'records-archive')!;
    target.contradictions.pop();
    const scored = scoreScopingReplay(corpus, input.candidate);
    expect(scored.cases.find((item) => item.caseId === 'records-archive')).toMatchObject({
      status: 'incomplete',
      requirementCoverage: null,
      contradictionsCaught: null,
      roundsToCompletion: null,
    });
    const result = compareScopingReleases(input);
    expect(result.metrics.requirementCoverage.result).toBe('incomparable');
    expect(result.metrics.contradictionsCaught.result).toBe('incomparable');
    expect(result.metrics.roundsToCompletion.result).toBe('incomparable');
    expect(result.result).toBe('incomparable');
  });
});
