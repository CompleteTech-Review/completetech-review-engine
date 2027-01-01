import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareScopingReleaseCaseDeltas } from '../src/scope-case-release-deltas.js';
import { compareScopingReleases } from '../src/scope-release-comparison.js';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(
  resolve('../../fixtures/evaluation/scoping-balanced-label-churn-v1/corpus.json'),
);

function replay(): ScopingReplay {
  return {
    fixtureVersion: corpus.version,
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

function request() {
  const baseline = replay();
  const candidate = replay();
  const [, second] = baseline.cases;
  const [firstCandidate, secondCandidate] = candidate.cases;
  firstCandidate!.requirements.find((item) => item.requirementId === 'r1')!.covered = false;
  firstCandidate!.contradictions.find((item) => item.contradictionId === 'c1')!.caught = false;
  firstCandidate!.rounds = 5;
  second!.requirements.find((item) => item.requirementId === 'r1')!.covered = false;
  second!.contradictions.find((item) => item.contradictionId === 'c1')!.caught = false;
  secondCandidate!.requirements.find((item) => item.requirementId === 'r1')!.covered = true;
  secondCandidate!.contradictions.find((item) => item.contradictionId === 'c1')!.caught = true;
  secondCandidate!.rounds = 3;
  return {
    baselineRelease: 'synthetic-baseline',
    candidateRelease: 'synthetic-candidate',
    rubricId: 'fictional-scoping-rubric@1.0.0',
    corpus,
    baseline,
    candidate,
    tolerance: {
      version: 1 as const,
      maxAdverseChange: {
        contradictionsCaught: 0,
        requirementCoverage: 0,
        roundsToCompletion: 0,
      },
    },
  };
}

describe('balanced scoping label churn fixture', () => {
  it('labels offsetting case changes while aggregate metrics remain exactly unchanged', () => {
    const input = request();
    const comparison = compareScopingReleases(input);
    const result = compareScopingReleaseCaseDeltas(input);

    expect(result.comparison).toEqual(comparison);
    expect(result.comparison.metrics.requirementCoverage.change).toBe(0);
    expect(result.comparison.metrics.contradictionsCaught.change).toBe(0);
    expect(result.comparison.metrics.roundsToCompletion.change).toBe(0);
    expect(result.comparison.result).toBe('within-tolerance');
    expect(result.cases).toEqual([
      {
        caseId: 'analytics-platform',
        newlyMissedRequirementIds: ['r1'],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: ['c1'],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 1,
      },
      {
        caseId: 'field-research-app',
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: ['r1'],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: ['c1'],
        roundsToCompletionChange: -1,
      },
      {
        caseId: 'records-archive',
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 0,
      },
    ]);
  });

  it('keeps results stable when replay order changes and distinguishes absent evidence', () => {
    const input = request();
    const original = compareScopingReleaseCaseDeltas(input);
    input.baseline.cases.reverse();
    input.candidate.cases.reverse();
    input.baseline.cases[0]!.requirements.reverse();
    input.candidate.cases[0]!.contradictions.reverse();
    expect(compareScopingReleaseCaseDeltas(input)).toEqual(original);

    input.candidate.cases = input.candidate.cases.filter(
      (item) => item.caseId !== 'records-archive',
    );
    const incomplete = compareScopingReleaseCaseDeltas(input);
    expect(incomplete.cases.find((item) => item.caseId === 'records-archive')).toEqual({
      caseId: 'records-archive',
      newlyMissedRequirementIds: null,
      recoveredRequirementIds: null,
      newlyMissedContradictionIds: null,
      recoveredContradictionIds: null,
      roundsToCompletionChange: null,
    });
    expect(incomplete.cases.find((item) => item.caseId === 'analytics-platform')).toMatchObject({
      newlyMissedRequirementIds: ['r1'],
      recoveredRequirementIds: [],
    });
    expect(incomplete.cases.find((item) => item.caseId === 'field-research-app')).toMatchObject({
      newlyMissedRequirementIds: [],
      recoveredRequirementIds: ['r1'],
    });
    expect(incomplete.comparison.result).toBe('incomparable');
  });
});
