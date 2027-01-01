import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleaseCaseDeltas } from '../src/scope-case-release-deltas.js';
import { compareScopingReleaseAnswerAttribution } from '../src/scoping-answer-attribution.js';
import type { ScopeReleaseComparisonInput } from '../src/scope-release-comparison.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(
  resolve('../../fixtures/evaluation/scoping-multiple-resolutions/corpus.json'),
);

function replay(): ScopingReplay {
  return {
    fixtureVersion: 'scoping-v1',
    cases: corpus.cases.map((item) => ({
      caseId: item.id,
      completed: true,
      rounds: 4,
      requirements: item.requirements.map((requirement) => ({
        requirementId: requirement.id,
        answerIds: [...requirement.answerIds],
        covered: true,
      })),
      contradictions: item.contradictions.map((contradiction) => ({
        contradictionId: contradiction.id,
        answerIds: [...contradiction.answerIds],
        caught: true,
      })),
    })),
  };
}

function request(): ScopeReleaseComparisonInput {
  return {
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
  };
}

describe('scoping answer attribution', () => {
  it('attributes changed labels to case-local answers and separates contradiction roles', () => {
    const input = request();
    const baseline = input.baseline.cases[0]!;
    const candidate = input.candidate.cases[0]!;
    baseline.requirements[0]!.covered = false;
    baseline.requirements[1]!.covered = false;
    candidate.contradictions[0]!.caught = false;
    const report = compareScopingReleaseAnswerAttribution(input);

    expect(report.comparison).toEqual(compareScopingReleaseCaseDeltas(input).comparison);
    expect(report.cases[0]).toEqual({
      caseId: 'analytics-platform',
      newlyMissedRequirements: [],
      recoveredRequirements: [
        { requirementId: 'r1', answerIds: ['a5'] },
        { requirementId: 'r2', answerIds: ['a5'] },
      ],
      newlyMissedContradictions: [
        {
          contradictionId: 'c1',
          resolutionAnswerId: 'a5',
          conflictingAnswerIds: ['a1', 'a2'],
        },
      ],
      recoveredContradictions: [],
    });
    expect(report.cases[1]!.caseId).toBe('field-research-app');
    expect(report.cases[1]!.newlyMissedRequirements).toEqual([]);
  });

  it('does not merge reused IDs across cases and preserves offsetting losses and recoveries', () => {
    const input = request();
    input.baseline.cases[0]!.requirements[0]!.covered = false;
    input.candidate.cases[1]!.requirements[0]!.covered = false;
    const report = compareScopingReleaseAnswerAttribution(input);

    expect(report.comparison.metrics.requirementCoverage.change).toBe(0);
    expect(report.cases[0]!.recoveredRequirements).toEqual([
      { requirementId: 'r1', answerIds: ['a5'] },
    ]);
    expect(report.cases[1]!.newlyMissedRequirements).toEqual([
      { requirementId: 'r1', answerIds: ['a5', 'a6'] },
    ]);
  });

  it('keeps incomplete cases unavailable and is stable when replay inputs are reordered', () => {
    const input = request();
    input.candidate.cases[0]!.requirements.pop();
    const incomplete = compareScopingReleaseAnswerAttribution(input);
    expect(incomplete.cases[0]).toEqual({
      caseId: 'analytics-platform',
      newlyMissedRequirements: null,
      recoveredRequirements: null,
      newlyMissedContradictions: null,
      recoveredContradictions: null,
    });

    const ordered = request();
    const expected = compareScopingReleaseAnswerAttribution(ordered);
    ordered.baseline.cases.reverse();
    ordered.candidate.cases.reverse();
    ordered.baseline.cases[0]!.requirements.reverse();
    ordered.candidate.cases[0]!.contradictions.reverse();
    expect(compareScopingReleaseAnswerAttribution(ordered)).toEqual(expected);
  });

  it('preserves comparison failure behavior for invalid replay references', () => {
    const input = request();
    input.candidate.cases[0]!.requirements[0]!.answerIds = ['a1'];
    expect(() => compareScopingReleaseAnswerAttribution(input)).toThrow('Invalid scoping replay');
  });
});
