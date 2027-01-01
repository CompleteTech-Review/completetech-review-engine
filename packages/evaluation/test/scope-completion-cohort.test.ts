import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import {
  reportScopingCompletionCohort,
  type ScopeCompletionCohortInput,
} from '../src/scope-completion-cohort.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(resolve('../../fixtures/evaluation/scoping-v1/corpus.json'));
const outcome = (caseId: string, rounds = 4): ScopingReplay['cases'][number] => ({
  caseId,
  completed: true,
  rounds,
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
const request = (): ScopeCompletionCohortInput => ({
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

const incomplete = (caseId: string): ScopingReplay['cases'][number] => ({
  caseId,
  completed: false,
  rounds: null,
  requirements: [],
  contradictions: [],
});

describe('scoping completion cohort', () => {
  it('reports paired round differences and separates dropout from newly measured cases', () => {
    const input = request();
    const [dropout, newly, steady] = corpus.cases.map((item) => item.id);
    input.baseline.cases = [outcome(dropout!, 8), incomplete(newly!), outcome(steady!, 5)];
    input.candidate.cases = [incomplete(dropout!), outcome(newly!, 3), outcome(steady!, 6)];
    const report = reportScopingCompletionCohort(input);
    expect(report.cohorts.measuredOnBoth).toEqual([
      { caseId: steady, baselineRounds: 5, candidateRounds: 6, difference: 1 },
    ]);
    expect(report.cohorts.newlyMeasured).toEqual([
      { caseId: newly, baseline: 'explicitly-incomplete', candidateRounds: 3 },
    ]);
    expect(report.cohorts.noLongerMeasured).toEqual([
      { caseId: dropout, baselineRounds: 8, candidate: 'explicitly-incomplete' },
    ]);
    const observedBaselineMean = (8 + 5) / 2;
    const observedCandidateMean = (3 + 6) / 2;
    expect(observedCandidateMean).toBeLessThan(observedBaselineMean);
    expect(report.cohorts.measuredOnBoth[0]?.difference).toBe(1);
    expect(report.comparison.metrics.roundsToCompletion).toMatchObject({
      baseline: { score: null },
      candidate: { score: null },
      result: 'incomparable',
    });
  });

  it('distinguishes replay omissions from explicit incomplete interviews', () => {
    const input = request();
    const [missing, incompleteCase, bothMissing] = corpus.cases.map((item) => item.id);
    input.baseline.cases = [outcome(missing!), incomplete(incompleteCase!)];
    input.candidate.cases = [incomplete(missing!)];
    const report = reportScopingCompletionCohort(input);
    expect(report.cohorts.newlyMeasured).toEqual([]);
    expect(report.cohorts.noLongerMeasured).toEqual([
      { caseId: missing, baselineRounds: 4, candidate: 'explicitly-incomplete' },
    ]);
    expect(report.cohorts.unmeasuredOnBoth).toEqual([
      {
        caseId: incompleteCase,
        baseline: 'explicitly-incomplete',
        candidate: 'missing-replay-case',
      },
      { caseId: bothMissing, baseline: 'missing-replay-case', candidate: 'missing-replay-case' },
    ]);
  });

  it('reports an empty paired cohort while preserving release aggregates', () => {
    const input = request();
    const [first, second, third] = corpus.cases.map((item) => item.id);
    input.baseline.cases = [outcome(first!), incomplete(second!), incomplete(third!)];
    input.candidate.cases = [incomplete(first!), outcome(second!), incomplete(third!)];
    const report = reportScopingCompletionCohort(input);
    expect(report.cohorts.measuredOnBoth).toEqual([]);
    expect(report.comparison.metrics.roundsToCompletion.baseline.score).toBeNull();
  });

  it('rejects mismatched answer references via the shared scorer', () => {
    const input = request();
    input.candidate.cases[0]!.requirements[0]!.answerIds = ['unknown'];
    expect(() => reportScopingCompletionCohort(input)).toThrow('Invalid scoping replay');
  });

  it('is stable when replay case order changes', () => {
    const input = request();
    const original = reportScopingCompletionCohort(input);
    input.baseline.cases.reverse();
    input.candidate.cases.reverse();
    expect(reportScopingCompletionCohort(input)).toEqual(original);
  });
});
