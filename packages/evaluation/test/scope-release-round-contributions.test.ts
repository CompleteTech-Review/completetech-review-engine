import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus, type ScopingCorpus } from '../src/scoping-corpus.js';
import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from '../src/scope-release-comparison.js';
import {
  compareScopingReleaseRoundContributions,
  type ScopeReleaseRoundContributionsReport,
} from '../src/scope-release-round-contributions.js';
import { scoreScopingReplay, type ScopingReplay } from '../src/scoping-score.js';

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

const replay = (rounds = 4): ScopingReplay => ({
  fixtureVersion: corpus.version,
  cases: corpus.cases.map((item) => outcome(item.id, rounds)),
});

const request = (): ScopeReleaseComparisonInput => ({
  baselineRelease: 'fictional-release-1.2.0',
  candidateRelease: 'fictional-release-1.3.0',
  rubricId: 'fictional-scope-rubric@2.1.0',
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

function adjacent(value: number, direction: -1 | 1): number {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value);
  let bits = view.getBigUint64(0);
  bits += value > 0 === direction > 0 ? 1n : -1n;
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

function expectReconciledWithScorer(
  input: ScopeReleaseComparisonInput,
  report: ScopeReleaseRoundContributionsReport,
): void {
  const baselineScore = scoreScopingReplay(input.corpus, input.baseline);
  const candidateScore = scoreScopingReplay(input.corpus, input.candidate);
  const expectedComparison = compareScopingReleases(input);

  expect(report.version).toBe(1);
  expect(report.comparison).toEqual(expectedComparison);
  expect(report.comparison.tolerance).toBe(input.tolerance);

  const { longer, shorter, unchanged, incomplete } = report.rounds.groups;
  for (const group of [longer, shorter, unchanged]) {
    expect(group.caseCount).toBe(group.cases.length);
    expect(group.caseIds).toEqual(group.cases.map((item) => item.caseId));
    expect(group.baselineRounds).toBe(
      group.cases.reduce((sum, item) => sum + item.baselineRounds, 0),
    );
    expect(group.candidateRounds).toBe(
      group.cases.reduce((sum, item) => sum + item.candidateRounds, 0),
    );
    expect(group.roundChange).toBe(group.candidateRounds - group.baselineRounds);
    expect(group.roundChange).toBe(group.cases.reduce((sum, item) => sum + item.roundChange, 0));
  }
  expect(incomplete.caseCount).toBe(incomplete.cases.length);
  expect(incomplete.caseIds).toEqual(incomplete.cases.map((item) => item.caseId));
  expect(incomplete.baselineRounds).toBe(
    incomplete.cases.reduce((sum, item) => sum + (item.baselineRounds ?? 0), 0),
  );
  expect(incomplete.candidateRounds).toBe(
    incomplete.cases.reduce((sum, item) => sum + (item.candidateRounds ?? 0), 0),
  );

  const allCaseIds = [
    ...longer.caseIds,
    ...shorter.caseIds,
    ...unchanged.caseIds,
    ...incomplete.caseIds,
  ];
  expect(new Set(allCaseIds).size).toBe(allCaseIds.length);
  expect([...allCaseIds].sort()).toEqual(baselineScore.cases.map((item) => item.caseId).sort());

  expect(report.rounds.comparableCaseCount).toBe(
    longer.caseCount + shorter.caseCount + unchanged.caseCount,
  );
  expect(report.rounds.incompleteCaseCount).toBe(incomplete.caseCount);
  expect(report.rounds.totalCaseCount).toBe(
    report.rounds.comparableCaseCount + report.rounds.incompleteCaseCount,
  );
  expect(report.rounds.totalCaseCount).toBe(input.corpus.cases.length);
  expect(report.rounds.totalCaseCount).toBe(
    report.comparison.metrics.roundsToCompletion.baseline.denominator,
  );
  expect(report.rounds.totalCaseCount).toBe(
    report.comparison.metrics.roundsToCompletion.candidate.denominator,
  );

  expect(report.rounds.comparableBaselineRounds).toBe(
    longer.baselineRounds + shorter.baselineRounds + unchanged.baselineRounds,
  );
  expect(report.rounds.comparableCandidateRounds).toBe(
    longer.candidateRounds + shorter.candidateRounds + unchanged.candidateRounds,
  );
  expect(report.rounds.comparableRoundChange).toBe(
    longer.roundChange + shorter.roundChange + unchanged.roundChange,
  );
  expect(report.rounds.comparableRoundChange).toBe(
    report.rounds.comparableCandidateRounds - report.rounds.comparableBaselineRounds,
  );

  const scoredBaselineRounds = baselineScore.cases.reduce(
    (sum, item) => sum + (item.roundsToCompletion ?? 0),
    0,
  );
  const scoredCandidateRounds = candidateScore.cases.reduce(
    (sum, item) => sum + (item.roundsToCompletion ?? 0),
    0,
  );

  expect(report.rounds.totalBaselineRounds).toBe(
    report.rounds.comparableBaselineRounds + incomplete.baselineRounds,
  );
  expect(report.rounds.totalCandidateRounds).toBe(
    report.rounds.comparableCandidateRounds + incomplete.candidateRounds,
  );
  expect(report.rounds.totalBaselineRounds).toBe(scoredBaselineRounds);
  expect(report.rounds.totalCandidateRounds).toBe(scoredCandidateRounds);
  expect(report.rounds.totalBaselineRounds).toBe(
    report.comparison.metrics.roundsToCompletion.baseline.numerator,
  );
  expect(report.rounds.totalCandidateRounds).toBe(
    report.comparison.metrics.roundsToCompletion.candidate.numerator,
  );

  if (baselineScore.aggregate.status === 'complete') {
    expect(report.rounds.totalBaselineRounds / report.rounds.totalCaseCount).toBe(
      baselineScore.aggregate.meanRoundsToCompletion,
    );
  }
  if (candidateScore.aggregate.status === 'complete') {
    expect(report.rounds.totalCandidateRounds / report.rounds.totalCaseCount).toBe(
      candidateScore.aggregate.meanRoundsToCompletion,
    );
  }
  if (
    baselineScore.aggregate.status === 'complete' &&
    candidateScore.aggregate.status === 'complete'
  ) {
    expect(report.rounds.incompleteCaseCount).toBe(0);
    expect(report.rounds.comparableRoundChange).toBe(scoredCandidateRounds - scoredBaselineRounds);
  }
}

describe('scoping release round contributions', () => {
  it('explains offsetting round changes when baseline and candidate averages are equal', () => {
    const input = request();
    input.candidate.cases[0]!.rounds = 6;
    input.candidate.cases[1]!.rounds = 2;
    input.candidate.cases[2]!.rounds = 4;

    const result = compareScopingReleaseRoundContributions(input);
    expectReconciledWithScorer(input, result);

    expect(result.comparison.metrics.roundsToCompletion).toEqual({
      baseline: { score: 4, numerator: 12, denominator: 3 },
      candidate: { score: 4, numerator: 12, denominator: 3 },
      change: 0,
      result: 'within-tolerance',
    });
    expect(result.comparison.result).toBe('within-tolerance');
    expect(result.rounds).toEqual({
      comparableCaseCount: 3,
      incompleteCaseCount: 0,
      totalCaseCount: 3,
      comparableBaselineRounds: 12,
      comparableCandidateRounds: 12,
      comparableRoundChange: 0,
      totalBaselineRounds: 12,
      totalCandidateRounds: 12,
      groups: {
        longer: {
          caseCount: 1,
          caseIds: ['browser-portal'],
          baselineRounds: 4,
          candidateRounds: 6,
          roundChange: 2,
          cases: [
            {
              caseId: 'browser-portal',
              baselineRounds: 4,
              candidateRounds: 6,
              roundChange: 2,
            },
          ],
        },
        shorter: {
          caseCount: 1,
          caseIds: ['partner-api'],
          baselineRounds: 4,
          candidateRounds: 2,
          roundChange: -2,
          cases: [
            {
              caseId: 'partner-api',
              baselineRounds: 4,
              candidateRounds: 2,
              roundChange: -2,
            },
          ],
        },
        unchanged: {
          caseCount: 1,
          caseIds: ['records-service'],
          baselineRounds: 4,
          candidateRounds: 4,
          roundChange: 0,
          cases: [
            {
              caseId: 'records-service',
              baselineRounds: 4,
              candidateRounds: 4,
              roundChange: 0,
            },
          ],
        },
        incomplete: {
          caseCount: 0,
          caseIds: [],
          baselineRounds: 0,
          candidateRounds: 0,
          cases: [],
        },
      },
    });
  });

  it('is invariant to reordered cases and nested outcomes', () => {
    const ordered = request();
    ordered.candidate.cases[0]!.rounds = 6;
    ordered.candidate.cases[1]!.rounds = 2;
    const expected = compareScopingReleaseRoundContributions(ordered);
    expectReconciledWithScorer(ordered, expected);

    const reordered = request();
    reordered.candidate.cases[0]!.rounds = 6;
    reordered.candidate.cases[1]!.rounds = 2;
    const reversedCorpus: ScopingCorpus = {
      version: corpus.version,
      cases: [...corpus.cases].reverse(),
    };
    reordered.corpus = reversedCorpus;
    reordered.baseline.cases.reverse();
    reordered.candidate.cases.reverse();
    reordered.baseline.cases[0]!.requirements.reverse();
    reordered.candidate.cases[0]!.contradictions.reverse();

    const actual = compareScopingReleaseRoundContributions(reordered);
    expect(actual).toEqual(expected);
    expectReconciledWithScorer(reordered, actual);
  });

  it('keeps cases with missing replay evidence separately identifiable and reconciles sums', () => {
    const missingRequirement = request();
    missingRequirement.candidate.cases[0]!.rounds = 7;
    missingRequirement.candidate.cases[0]!.requirements.pop();
    missingRequirement.candidate.cases[1]!.rounds = 5;

    const reqReport = compareScopingReleaseRoundContributions(missingRequirement);
    expectReconciledWithScorer(missingRequirement, reqReport);
    expect(reqReport.comparison.result).toBe('incomparable');
    expect(reqReport.comparison.metrics.roundsToCompletion).toEqual({
      baseline: { score: 4, numerator: 12, denominator: 3 },
      candidate: { score: null, numerator: 9, denominator: 3 },
      change: null,
      result: 'incomparable',
    });
    expect(reqReport.rounds.groups.incomplete).toEqual({
      caseCount: 1,
      caseIds: ['browser-portal'],
      baselineRounds: 4,
      candidateRounds: 0,
      cases: [
        {
          caseId: 'browser-portal',
          baselineStatus: 'complete',
          candidateStatus: 'incomplete',
          baselineRounds: 4,
          candidateRounds: null,
        },
      ],
    });
    expect(reqReport.rounds.groups.longer.caseIds).toEqual(['partner-api']);
    expect(reqReport.rounds.groups.unchanged.caseIds).toEqual(['records-service']);
    expect(reqReport.rounds.groups.shorter.caseIds).toEqual([]);

    const missingCase = request();
    missingCase.baseline.cases.pop();
    missingCase.candidate.cases[0]!.rounds = 3;

    const missingCaseReport = compareScopingReleaseRoundContributions(missingCase);
    expectReconciledWithScorer(missingCase, missingCaseReport);
    expect(missingCaseReport.comparison.result).toBe('incomparable');
    expect(missingCaseReport.rounds.groups.incomplete).toEqual({
      caseCount: 1,
      caseIds: ['records-service'],
      baselineRounds: 0,
      candidateRounds: 4,
      cases: [
        {
          caseId: 'records-service',
          baselineStatus: 'incomplete',
          candidateStatus: 'complete',
          baselineRounds: null,
          candidateRounds: 4,
        },
      ],
    });
    expect(missingCaseReport.rounds.groups.shorter.caseIds).toEqual(['browser-portal']);
    expect(missingCaseReport.rounds.groups.unchanged.caseIds).toEqual(['partner-api']);
  });

  it('keeps an incomplete interview separately identifiable while preserving denominators', () => {
    const input = request();
    input.candidate.cases[0]!.completed = false;
    input.candidate.cases[0]!.rounds = null;
    input.candidate.cases[1]!.rounds = 6;
    input.candidate.cases[2]!.rounds = 2;

    const result = compareScopingReleaseRoundContributions(input);
    expectReconciledWithScorer(input, result);

    expect(result.comparison.result).toBe('incomparable');
    expect(result.comparison.metrics.roundsToCompletion).toEqual({
      baseline: { score: 4, numerator: 12, denominator: 3 },
      candidate: { score: null, numerator: 8, denominator: 3 },
      change: null,
      result: 'incomparable',
    });
    expect(result.rounds.comparableCaseCount).toBe(2);
    expect(result.rounds.incompleteCaseCount).toBe(1);
    expect(result.rounds.comparableBaselineRounds).toBe(8);
    expect(result.rounds.comparableCandidateRounds).toBe(8);
    expect(result.rounds.comparableRoundChange).toBe(0);
    expect(result.rounds.groups.longer.caseIds).toEqual(['partner-api']);
    expect(result.rounds.groups.shorter.caseIds).toEqual(['records-service']);
    expect(result.rounds.groups.unchanged.caseIds).toEqual([]);
    expect(result.rounds.groups.incomplete).toEqual({
      caseCount: 1,
      caseIds: ['browser-portal'],
      baselineRounds: 4,
      candidateRounds: 0,
      cases: [
        {
          caseId: 'browser-portal',
          baselineStatus: 'complete',
          candidateStatus: 'incomplete',
          baselineRounds: 4,
          candidateRounds: null,
        },
      ],
    });
  });

  it('handles empty comparable groups when all cases are incomplete or fall in a single group', () => {
    const allIncomplete = request();
    allIncomplete.baseline.cases[0]!.completed = false;
    allIncomplete.baseline.cases[0]!.rounds = null;
    allIncomplete.candidate.cases[1]!.completed = false;
    allIncomplete.candidate.cases[1]!.rounds = null;
    allIncomplete.baseline.cases[2]!.contradictions.pop();
    allIncomplete.candidate.cases[2]!.rounds = null;

    const noneComparable = compareScopingReleaseRoundContributions(allIncomplete);
    expectReconciledWithScorer(allIncomplete, noneComparable);
    expect(noneComparable.comparison.result).toBe('incomparable');
    expect(noneComparable.rounds.comparableCaseCount).toBe(0);
    expect(noneComparable.rounds.incompleteCaseCount).toBe(3);
    expect(noneComparable.rounds.comparableBaselineRounds).toBe(0);
    expect(noneComparable.rounds.comparableCandidateRounds).toBe(0);
    expect(noneComparable.rounds.comparableRoundChange).toBe(0);
    expect(noneComparable.rounds.totalBaselineRounds).toBe(4);
    expect(noneComparable.rounds.totalCandidateRounds).toBe(4);
    const emptyGroup = {
      caseCount: 0,
      caseIds: [],
      baselineRounds: 0,
      candidateRounds: 0,
      roundChange: 0,
      cases: [],
    };
    expect(noneComparable.rounds.groups.longer).toEqual(emptyGroup);
    expect(noneComparable.rounds.groups.shorter).toEqual(emptyGroup);
    expect(noneComparable.rounds.groups.unchanged).toEqual(emptyGroup);
    expect(noneComparable.rounds.groups.incomplete).toEqual({
      caseCount: 3,
      caseIds: ['browser-portal', 'partner-api', 'records-service'],
      baselineRounds: 4,
      candidateRounds: 4,
      cases: [
        {
          caseId: 'browser-portal',
          baselineStatus: 'incomplete',
          candidateStatus: 'complete',
          baselineRounds: null,
          candidateRounds: 4,
        },
        {
          caseId: 'partner-api',
          baselineStatus: 'complete',
          candidateStatus: 'incomplete',
          baselineRounds: 4,
          candidateRounds: null,
        },
        {
          caseId: 'records-service',
          baselineStatus: 'incomplete',
          candidateStatus: 'incomplete',
          baselineRounds: null,
          candidateRounds: null,
        },
      ],
    });

    const allUnchanged = request();
    const unchangedOnly = compareScopingReleaseRoundContributions(allUnchanged);
    expectReconciledWithScorer(allUnchanged, unchangedOnly);
    expect(unchangedOnly.rounds.groups.longer).toEqual(emptyGroup);
    expect(unchangedOnly.rounds.groups.shorter).toEqual(emptyGroup);
    expect(unchangedOnly.rounds.groups.unchanged.caseCount).toBe(3);
    expect(unchangedOnly.rounds.groups.unchanged.baselineRounds).toBe(12);
    expect(unchangedOnly.rounds.groups.unchanged.candidateRounds).toBe(12);

    const allLonger = request();
    allLonger.candidate.cases.forEach((item) => {
      item.rounds = 5;
    });
    const longerOnly = compareScopingReleaseRoundContributions(allLonger);
    expectReconciledWithScorer(allLonger, longerOnly);
    expect(longerOnly.rounds.groups.longer.caseCount).toBe(3);
    expect(longerOnly.rounds.groups.longer.roundChange).toBe(3);
    expect(longerOnly.rounds.groups.shorter).toEqual(emptyGroup);
    expect(longerOnly.rounds.groups.unchanged).toEqual(emptyGroup);

    const allShorter = request();
    allShorter.candidate.cases.forEach((item) => {
      item.rounds = 3;
    });
    const shorterOnly = compareScopingReleaseRoundContributions(allShorter);
    expectReconciledWithScorer(allShorter, shorterOnly);
    expect(shorterOnly.rounds.groups.longer).toEqual(emptyGroup);
    expect(shorterOnly.rounds.groups.shorter.caseCount).toBe(3);
    expect(shorterOnly.rounds.groups.shorter.roundChange).toBe(-3);
    expect(shorterOnly.rounds.groups.unchanged).toEqual(emptyGroup);
  });

  it('preserves the exact-tolerance verdict for net round increases with offsetting cases', () => {
    const input = request();
    input.candidate.cases[0]!.rounds = 6;
    input.candidate.cases[1]!.rounds = 3;
    input.candidate.cases[2]!.rounds = 4;
    input.tolerance.maxAdverseChange.roundsToCompletion = 1 / 3;

    const atTolerance = compareScopingReleaseRoundContributions(input);
    expectReconciledWithScorer(input, atTolerance);
    expect(atTolerance.comparison.metrics.roundsToCompletion.result).toBe('within-tolerance');
    expect(atTolerance.comparison.result).toBe('within-tolerance');
    expect(atTolerance.rounds.comparableRoundChange).toBe(1);
    expect(atTolerance.rounds.groups.longer).toMatchObject({
      caseCount: 1,
      caseIds: ['browser-portal'],
      baselineRounds: 4,
      candidateRounds: 6,
      roundChange: 2,
    });
    expect(atTolerance.rounds.groups.shorter).toMatchObject({
      caseCount: 1,
      caseIds: ['partner-api'],
      baselineRounds: 4,
      candidateRounds: 3,
      roundChange: -1,
    });
    expect(atTolerance.rounds.groups.unchanged).toMatchObject({
      caseCount: 1,
      caseIds: ['records-service'],
      baselineRounds: 4,
      candidateRounds: 4,
      roundChange: 0,
    });

    input.tolerance.maxAdverseChange.roundsToCompletion = adjacent(1 / 3, -1);
    const justAboveTolerance = compareScopingReleaseRoundContributions(input);
    expectReconciledWithScorer(input, justAboveTolerance);
    expect(justAboveTolerance.comparison.metrics.roundsToCompletion.result).toBe('regression');
    expect(justAboveTolerance.comparison.result).toBe('regression');
    expect(justAboveTolerance.rounds).toEqual(atTolerance.rounds);

    const integerBoundary = request();
    integerBoundary.candidate.cases[0]!.rounds = 8;
    integerBoundary.candidate.cases[1]!.rounds = 3;
    integerBoundary.candidate.cases[2]!.rounds = 4;
    integerBoundary.tolerance.maxAdverseChange.roundsToCompletion = 1;

    const atIntegerTolerance = compareScopingReleaseRoundContributions(integerBoundary);
    expectReconciledWithScorer(integerBoundary, atIntegerTolerance);
    expect(atIntegerTolerance.comparison.metrics.roundsToCompletion.result).toBe(
      'within-tolerance',
    );
    expect(atIntegerTolerance.comparison.result).toBe('within-tolerance');
    expect(atIntegerTolerance.rounds.comparableRoundChange).toBe(3);

    integerBoundary.tolerance.maxAdverseChange.roundsToCompletion = adjacent(1, -1);
    const aboveIntegerTolerance = compareScopingReleaseRoundContributions(integerBoundary);
    expectReconciledWithScorer(integerBoundary, aboveIntegerTolerance);
    expect(aboveIntegerTolerance.comparison.metrics.roundsToCompletion.result).toBe('regression');
    expect(aboveIntegerTolerance.comparison.result).toBe('regression');
    expect(aboveIntegerTolerance.rounds).toEqual(atIntegerTolerance.rounds);

    const coverageRegression = request();
    coverageRegression.candidate.cases[0]!.requirements[0]!.covered = false;
    coverageRegression.candidate.cases[0]!.rounds = 6;
    coverageRegression.candidate.cases[1]!.rounds = 2;
    const mixedVerdict = compareScopingReleaseRoundContributions(coverageRegression);
    expectReconciledWithScorer(coverageRegression, mixedVerdict);
    expect(mixedVerdict.comparison.metrics.roundsToCompletion.result).toBe('within-tolerance');
    expect(mixedVerdict.comparison.metrics.requirementCoverage.result).toBe('regression');
    expect(mixedVerdict.comparison.result).toBe('regression');
  });

  it('derives comparison and round groups from one validated snapshot and rejects invalid inputs', () => {
    const input = request();
    let reads = 0;
    Object.defineProperty(input.candidate.cases[0], 'rounds', {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? 6 : 99;
      },
    });
    input.candidate.cases[1]!.rounds = 2;

    const result = compareScopingReleaseRoundContributions(input);
    expect(reads).toBe(1);
    expect(result.comparison.metrics.roundsToCompletion.candidate.numerator).toBe(12);
    expect(result.rounds.totalCandidateRounds).toBe(12);
    expect(result.rounds.groups.longer.cases[0]!.candidateRounds).toBe(6);

    const largeSafe = request();
    largeSafe.baseline.cases.forEach((item) => {
      item.rounds = 3_000_000_000_000_000;
    });
    largeSafe.candidate.cases.forEach((item) => {
      item.rounds = 3_000_000_000_000_000;
    });
    largeSafe.candidate.cases[0]!.rounds = 3_000_000_000_000_001;
    largeSafe.candidate.cases[1]!.rounds = 2_999_999_999_999_999;
    const largeResult = compareScopingReleaseRoundContributions(largeSafe);
    expectReconciledWithScorer(largeSafe, largeResult);
    expect(largeResult.rounds.comparableRoundChange).toBe(0);
    expect(largeResult.rounds.groups.longer.roundChange).toBe(1);
    expect(largeResult.rounds.groups.shorter.roundChange).toBe(-1);
    expect(largeResult.rounds.groups.unchanged.caseCount).toBe(1);

    const invalidIncomplete = request();
    invalidIncomplete.candidate.cases[0]!.completed = false;
    invalidIncomplete.candidate.cases[0]!.rounds = 4;
    expect(() => compareScopingReleaseRoundContributions(invalidIncomplete)).toThrow(
      'Invalid scoping replay',
    );

    const badAttribution = request();
    badAttribution.candidate.cases[0]!.requirements[0]!.answerIds = ['a1'];
    expect(() => compareScopingReleaseRoundContributions(badAttribution)).toThrow(
      'Invalid scoping replay',
    );

    const badTolerance = request();
    badTolerance.tolerance.maxAdverseChange.roundsToCompletion = -1;
    expect(() => compareScopingReleaseRoundContributions(badTolerance)).toThrow(
      'Invalid scoping release comparison',
    );

    const overflow = request();
    overflow.baseline.cases.forEach((item) => {
      item.rounds = Number.MAX_SAFE_INTEGER;
    });
    expect(() => compareScopingReleaseRoundContributions(overflow)).toThrow(
      'Invalid scoping replay',
    );
  });
});
