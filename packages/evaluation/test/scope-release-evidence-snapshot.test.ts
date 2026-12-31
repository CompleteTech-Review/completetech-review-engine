import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleaseCaseDeltas } from '../src/scope-case-release-deltas.js';
import type { ScopeReleaseComparisonInput } from '../src/scope-release-comparison.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(resolve('../../fixtures/evaluation/scoping-v1/corpus.json'));
const makeReplay = (): ScopingReplay => ({
  fixtureVersion: corpus.version,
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
});
const makeInput = (): ScopeReleaseComparisonInput => ({
  baselineRelease: 'release-1.2.0',
  candidateRelease: 'release-1.3.0',
  rubricId: 'scope-rubric@2.1.0',
  corpus,
  baseline: makeReplay(),
  candidate: makeReplay(),
  tolerance: {
    version: 1,
    maxAdverseChange: {
      contradictionsCaught: 0.1,
      requirementCoverage: 0.1,
      roundsToCompletion: 1,
    },
  },
});

describe('scoping release evidence snapshot', () => {
  it('rejects outcomes that can change between reads', () => {
    const input = makeInput();
    let reads = 0;
    const requirements = input.candidate.cases[1]!.requirements;
    Object.defineProperty(requirements[0]!, 'covered', {
      configurable: true,
      enumerable: true,
      get: () => ++reads === 1,
    });
    expect(() => compareScopingReleaseCaseDeltas(input)).toThrow(
      'Invalid scoping release comparison',
    );
    expect(reads).toBe(0);
  });

  it('uses one set of labels for the gate and explanations, including later cases', () => {
    const input = makeInput();
    const later = input.baseline.cases[1]!;
    const laterCandidate = input.candidate.cases[1]!;
    later.requirements[0]!.covered = false;
    laterCandidate.requirements[0]!.covered = true;
    laterCandidate.rounds = 7;
    const result = compareScopingReleaseCaseDeltas(input);
    expect(result.cases[1]).toMatchObject({
      caseId: later.caseId,
      newlyMissedRequirementIds: [],
      recoveredRequirementIds: [later.requirements[0]!.requirementId],
      roundsToCompletionChange: 3,
    });
    expect(result.comparison.metrics.requirementCoverage.change).toBeGreaterThan(0);
    expect(result.comparison.metrics.roundsToCompletion.change).toBeGreaterThan(0);
  });

  it('keeps label ordering independent while detecting contradictory later-case answers', () => {
    const input = makeInput();
    const expected = compareScopingReleaseCaseDeltas(input);
    input.baseline.cases.reverse();
    input.candidate.cases.reverse();
    input.baseline.cases[0]!.requirements.reverse();
    input.candidate.cases[0]!.contradictions.reverse();
    expect(compareScopingReleaseCaseDeltas(input)).toEqual(expected);

    const invalid = makeInput();
    invalid.candidate.cases[1]!.requirements[0]!.answerIds = ['contradictory-answer'];
    expect(() => compareScopingReleaseCaseDeltas(invalid)).toThrow('Invalid scoping replay');
  });
});
