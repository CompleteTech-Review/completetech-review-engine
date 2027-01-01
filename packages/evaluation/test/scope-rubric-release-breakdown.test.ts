import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus, type ScopingCorpus } from '../src/scoping-corpus.js';
import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from '../src/scope-release-comparison.js';
import { compareScopingRubricReleaseBreakdown } from '../src/scope-rubric-release-breakdown.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const fixtureCorpus = await loadScopingCorpus(
  resolve('../../fixtures/evaluation/scoping-v1/corpus.json'),
);

const fixtureOutcome = (caseId: string): ScopingReplay['cases'][number] => ({
  caseId,
  completed: true,
  rounds: 4,
  requirements: [
    { requirementId: 'r1', answerIds: ['a3'], covered: true },
    { requirementId: 'r2', answerIds: ['a4'], covered: true },
  ],
  contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
});

const fixtureReplay = (corpus: ScopingCorpus): ScopingReplay => ({
  fixtureVersion: 'scoping-v1',
  cases: corpus.cases.map((item) => fixtureOutcome(item.id)),
});

const baseRequest = (
  corpus: ScopingCorpus = fixtureCorpus,
  baseline: ScopingReplay = fixtureReplay(corpus),
  candidate: ScopingReplay = fixtureReplay(corpus),
): ScopeReleaseComparisonInput => ({
  baselineRelease: 'release-1.2.0',
  candidateRelease: 'release-1.3.0',
  rubricId: 'scope-rubric@2.1.0',
  corpus,
  baseline,
  candidate,
  tolerance: {
    version: 1,
    maxAdverseChange: {
      contradictionsCaught: 0.1,
      requirementCoverage: 0.1,
      roundsToCompletion: 1,
    },
  },
});

describe('scoping rubric release breakdown', () => {
  it('resolves reused answer IDs per case without cross-case bleeding', () => {
    const input = baseRequest();
    const original = compareScopingReleases(input);
    const result = compareScopingRubricReleaseBreakdown(input);

    expect(result.comparison).toEqual(original);
    expect(result.comparison.tolerance).toBe(input.tolerance);
    expect(result.rubrics).toEqual([
      {
        rubric: 'api-shield-interview-rubric@0.1.0',
        requirements: {
          expected: 2,
          sharedExpected: 0,
          baseline: { count: 2, score: 1 },
          candidate: { count: 2, score: 1 },
          change: 0,
        },
        contradictions: {
          expected: 1,
          sharedExpected: 0,
          baseline: { count: 1, score: 1 },
          candidate: { count: 1, score: 1 },
          change: 0,
        },
      },
      {
        rubric: 'data-steward-interview-rubric@0.1.0',
        requirements: {
          expected: 2,
          sharedExpected: 0,
          baseline: { count: 2, score: 1 },
          candidate: { count: 2, score: 1 },
          change: 0,
        },
        contradictions: {
          expected: 1,
          sharedExpected: 0,
          baseline: { count: 1, score: 1 },
          candidate: { count: 1, score: 1 },
          change: 0,
        },
      },
      {
        rubric: 'frontend-forge-interview-rubric@0.1.0',
        requirements: {
          expected: 2,
          sharedExpected: 0,
          baseline: { count: 2, score: 1 },
          candidate: { count: 2, score: 1 },
          change: 0,
        },
        contradictions: {
          expected: 1,
          sharedExpected: 0,
          baseline: { count: 1, score: 1 },
          candidate: { count: 1, score: 1 },
          change: 0,
        },
      },
    ]);
    expect(result.overlap).toEqual({
      overlappingRequirementCount: 0,
      overlappingContradictionCount: 0,
      rubricRequirementSubtotalSum: 6,
      globalRequirementExpected: 6,
      rubricContradictionSubtotalSum: 3,
      globalContradictionExpected: 3,
      hasOverlap: false,
    });
    expect(result.caseRounds).toEqual(
      fixtureCorpus.cases.map((item) => ({
        caseId: item.id,
        baselineRounds: 4,
        candidateRounds: 4,
        change: 0,
      })),
    );
  });

  it('counts each rubric once per item and reports cross-rubric overlap', () => {
    const corpus: ScopingCorpus = {
      version: 'scoping-v1',
      cases: [
        {
          id: 'multi-rubric-case',
          project: 'Synthetic multi-rubric case',
          answers: [
            { id: 'a1', question: 'Q1', answer: 'A1', rubric: 'rubric-alpha' },
            { id: 'a2', question: 'Q2', answer: 'A2', rubric: 'rubric-alpha' },
            { id: 'a3', question: 'Q3', answer: 'A3', rubric: 'rubric-beta' },
            { id: 'a4', question: 'Q4', answer: 'A4', rubric: 'rubric-beta' },
          ],
          requirements: [
            // Two answers share rubric-alpha plus one from rubric-beta: count once per rubric.
            { id: 'r1', text: 'R1', status: 'decided', answerIds: ['a1', 'a2', 'a3'] },
            // Two answers share rubric-alpha only: count once under rubric-alpha, not shared.
            { id: 'r2', text: 'R2', status: 'decided', answerIds: ['a1', 'a2'] },
          ],
          contradictions: [
            {
              id: 'c1',
              description: 'C1',
              answerIds: ['a1', 'a3'],
              resolution: 'Resolved',
              resolutionAnswerId: 'a4',
            },
          ],
        },
      ],
    };

    const baseline: ScopingReplay = {
      fixtureVersion: 'scoping-v1',
      cases: [
        {
          caseId: 'multi-rubric-case',
          completed: true,
          rounds: 3,
          requirements: [
            { requirementId: 'r1', answerIds: ['a1', 'a2', 'a3'], covered: true },
            { requirementId: 'r2', answerIds: ['a1', 'a2'], covered: false },
          ],
          contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a3'], caught: true }],
        },
      ],
    };
    const candidate: ScopingReplay = {
      fixtureVersion: 'scoping-v1',
      cases: [
        {
          caseId: 'multi-rubric-case',
          completed: true,
          rounds: 5,
          requirements: [
            { requirementId: 'r1', answerIds: ['a1', 'a2', 'a3'], covered: false },
            { requirementId: 'r2', answerIds: ['a1', 'a2'], covered: true },
          ],
          contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a3'], caught: false }],
        },
      ],
    };

    const input = baseRequest(corpus, baseline, candidate);
    const original = compareScopingReleases(input);
    const result = compareScopingRubricReleaseBreakdown(input);

    expect(result.comparison).toEqual(original);
    expect(result.rubrics).toEqual([
      {
        rubric: 'rubric-alpha',
        requirements: {
          expected: 2,
          sharedExpected: 1,
          baseline: { count: 1, score: 0.5 },
          candidate: { count: 1, score: 0.5 },
          change: 0,
        },
        contradictions: {
          expected: 1,
          sharedExpected: 1,
          baseline: { count: 1, score: 1 },
          candidate: { count: 0, score: 0 },
          change: -1,
        },
      },
      {
        rubric: 'rubric-beta',
        requirements: {
          expected: 1,
          sharedExpected: 1,
          baseline: { count: 1, score: 1 },
          candidate: { count: 0, score: 0 },
          change: -1,
        },
        contradictions: {
          expected: 1,
          sharedExpected: 1,
          baseline: { count: 1, score: 1 },
          candidate: { count: 0, score: 0 },
          change: -1,
        },
      },
    ]);
    expect(result.overlap).toEqual({
      overlappingRequirementCount: 1,
      overlappingContradictionCount: 1,
      rubricRequirementSubtotalSum: 3,
      globalRequirementExpected: 2,
      rubricContradictionSubtotalSum: 2,
      globalContradictionExpected: 1,
      hasOverlap: true,
    });
    expect(result.caseRounds).toEqual([
      {
        caseId: 'multi-rubric-case',
        baselineRounds: 3,
        candidateRounds: 5,
        change: 2,
      },
    ]);
  });

  it('exposes a rubric regression offset by another rubric improvement', () => {
    const input = baseRequest();
    const baselineFirst = input.baseline.cases[0]!;
    const baselineSecond = input.baseline.cases[1]!;
    const candidateFirst = input.candidate.cases[0]!;
    const candidateSecond = input.candidate.cases[1]!;

    baselineSecond.requirements[0]!.covered = false;
    baselineSecond.contradictions[0]!.caught = false;
    candidateFirst.requirements[0]!.covered = false;
    candidateFirst.contradictions[0]!.caught = false;
    candidateFirst.rounds = 5;
    candidateSecond.requirements[0]!.covered = true;
    candidateSecond.contradictions[0]!.caught = true;
    candidateSecond.rounds = 3;

    const original = compareScopingReleases(input);
    const result = compareScopingRubricReleaseBreakdown(input);

    expect(result.comparison).toEqual(original);
    expect(result.comparison.result).toBe('within-tolerance');
    expect(result.comparison.metrics.requirementCoverage.change).toBe(0);
    expect(result.comparison.metrics.contradictionsCaught.change).toBe(0);
    expect(result.comparison.metrics.roundsToCompletion.change).toBe(0);

    const frontend = result.rubrics.find(
      (entry) => entry.rubric === 'frontend-forge-interview-rubric@0.1.0',
    );
    const apiShield = result.rubrics.find(
      (entry) => entry.rubric === 'api-shield-interview-rubric@0.1.0',
    );
    expect(frontend?.requirements.change).toBe(-0.5);
    expect(frontend?.contradictions.change).toBe(-1);
    expect(apiShield?.requirements.change).toBe(0.5);
    expect(apiShield?.contradictions.change).toBe(1);
    expect(result.caseRounds[0]?.change).toBe(1);
    expect(result.caseRounds[1]?.change).toBe(-1);
    expect(result.caseRounds[2]?.change).toBe(0);
    expect(baselineFirst.rounds).toBe(4);
  });

  it('marks incomplete interview sides null without affecting complete rubrics', () => {
    const input = baseRequest();
    input.candidate.cases[0]!.completed = false;
    input.candidate.cases[0]!.rounds = null;
    input.candidate.cases[0]!.requirements.pop();

    const original = compareScopingReleases(input);
    const result = compareScopingRubricReleaseBreakdown(input);

    expect(result.comparison).toEqual(original);
    expect(result.comparison.result).toBe('incomparable');

    const frontend = result.rubrics.find(
      (entry) => entry.rubric === 'frontend-forge-interview-rubric@0.1.0',
    );
    const apiShield = result.rubrics.find(
      (entry) => entry.rubric === 'api-shield-interview-rubric@0.1.0',
    );
    expect(frontend).toEqual({
      rubric: 'frontend-forge-interview-rubric@0.1.0',
      requirements: {
        expected: 2,
        sharedExpected: 0,
        baseline: { count: 2, score: 1 },
        candidate: { count: null, score: null },
        change: null,
      },
      contradictions: {
        expected: 1,
        sharedExpected: 0,
        baseline: { count: 1, score: 1 },
        candidate: { count: null, score: null },
        change: null,
      },
    });
    expect(apiShield?.requirements.candidate).toEqual({ count: 2, score: 1 });
    expect(apiShield?.requirements.change).toBe(0);
    expect(result.caseRounds[0]).toEqual({
      caseId: fixtureCorpus.cases[0]!.id,
      baselineRounds: 4,
      candidateRounds: null,
      change: null,
    });
  });

  it('is stable under replay reordering', () => {
    const input = baseRequest();
    const first = compareScopingRubricReleaseBreakdown(input);

    input.baseline.cases.reverse();
    input.candidate.cases.reverse();
    input.baseline.cases[0]!.requirements.reverse();
    input.candidate.cases[0]!.contradictions.reverse();

    expect(compareScopingRubricReleaseBreakdown(input)).toEqual(first);
  });

  it('rejects missing answer evidence in the corpus', () => {
    const missingRequirementAnswer: ScopingCorpus = {
      version: 'scoping-v1',
      cases: [
        {
          id: 'missing-req-answer',
          project: 'Synthetic missing answer case',
          answers: [{ id: 'a1', question: 'Q1', answer: 'A1', rubric: 'rubric-alpha' }],
          requirements: [{ id: 'r1', text: 'R1', status: 'decided', answerIds: ['a99'] }],
          contradictions: [],
        },
      ],
    };
    const missingReqReplay: ScopingReplay = {
      fixtureVersion: 'scoping-v1',
      cases: [
        {
          caseId: 'missing-req-answer',
          completed: true,
          rounds: 2,
          requirements: [{ requirementId: 'r1', answerIds: ['a99'], covered: true }],
          contradictions: [],
        },
      ],
    };
    expect(() =>
      compareScopingRubricReleaseBreakdown(
        baseRequest(missingRequirementAnswer, missingReqReplay, missingReqReplay),
      ),
    ).toThrow('Missing scoping answer evidence');

    const missingContradictionAnswer: ScopingCorpus = {
      version: 'scoping-v1',
      cases: [
        {
          id: 'missing-con-answer',
          project: 'Synthetic missing contradiction answer case',
          answers: [{ id: 'a1', question: 'Q1', answer: 'A1', rubric: 'rubric-alpha' }],
          requirements: [{ id: 'r1', text: 'R1', status: 'decided', answerIds: ['a1'] }],
          contradictions: [
            {
              id: 'c1',
              description: 'C1',
              answerIds: ['a1', 'a2'],
              resolution: 'Resolved',
              resolutionAnswerId: 'a1',
            },
          ],
        },
      ],
    };
    const missingConReplay: ScopingReplay = {
      fixtureVersion: 'scoping-v1',
      cases: [
        {
          caseId: 'missing-con-answer',
          completed: true,
          rounds: 2,
          requirements: [{ requirementId: 'r1', answerIds: ['a1'], covered: true }],
          contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
        },
      ],
    };
    expect(() =>
      compareScopingRubricReleaseBreakdown(
        baseRequest(missingContradictionAnswer, missingConReplay, missingConReplay),
      ),
    ).toThrow('Missing scoping answer evidence');
  });
});
