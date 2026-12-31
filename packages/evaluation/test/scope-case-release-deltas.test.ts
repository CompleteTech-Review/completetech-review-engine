import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleaseCaseDeltas } from '../src/scope-case-release-deltas.js';
import { compareScopingReleases } from '../src/scope-release-comparison.js';
import type { ScopeReleaseComparisonInput } from '../src/scope-release-comparison.js';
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

describe('scoping case release deltas', () => {
  it('explains offsetting case changes while preserving the aggregate gate report', () => {
    const input = request();
    const [first, second] = input.baseline.cases;
    const [firstCandidate, secondCandidate] = input.candidate.cases;
    second!.requirements[0]!.covered = false;
    second!.contradictions[0]!.caught = false;
    firstCandidate!.requirements[0]!.covered = false;
    firstCandidate!.contradictions[0]!.caught = false;
    firstCandidate!.rounds = 5;
    secondCandidate!.requirements[0]!.covered = true;
    secondCandidate!.contradictions[0]!.caught = true;
    secondCandidate!.rounds = 3;

    const original = compareScopingReleases(input);
    const result = compareScopingReleaseCaseDeltas(input);
    expect(result.comparison).toEqual(original);
    expect(result.comparison.tolerance).toBe(input.tolerance);
    expect(result.comparison.metrics.requirementCoverage.change).toBe(0);
    expect(result.comparison.metrics.contradictionsCaught.change).toBe(0);
    expect(result.comparison.metrics.roundsToCompletion.change).toBe(0);
    expect(result.cases).toEqual([
      {
        caseId: first!.caseId,
        newlyMissedRequirementIds: ['r1'],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: ['c1'],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 1,
      },
      {
        caseId: second!.caseId,
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: ['r1'],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: ['c1'],
        roundsToCompletionChange: -1,
      },
      {
        caseId: input.baseline.cases[2]!.caseId,
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 0,
      },
    ]);
  });

  it('preserves unavailable case outcomes and is stable under replay reordering', () => {
    const input = request();
    input.candidate.cases[0]!.requirements.pop();
    const result = compareScopingReleaseCaseDeltas(input);
    expect(result.cases[0]).toEqual({
      caseId: corpus.cases[0]!.id,
      newlyMissedRequirementIds: null,
      recoveredRequirementIds: null,
      newlyMissedContradictionIds: null,
      recoveredContradictionIds: null,
      roundsToCompletionChange: null,
    });

    const ordered = request();
    const first = compareScopingReleaseCaseDeltas(ordered);
    ordered.baseline.cases.reverse();
    ordered.candidate.cases.reverse();
    ordered.baseline.cases[0]!.requirements.reverse();
    ordered.candidate.cases[0]!.contradictions.reverse();
    expect(compareScopingReleaseCaseDeltas(ordered)).toEqual(first);
  });

  it('rejects invalid answer attribution through the original replay validator', () => {
    const input = request();
    input.candidate.cases[0]!.requirements[0]!.answerIds = ['a1'];
    expect(() => compareScopingReleaseCaseDeltas(input)).toThrow('Invalid scoping replay');
  });
});
