import type { ScopingCorpus } from './scoping-corpus.js';
import { scoreScopingReplay, type ScopingReplay } from './scoping-score.js';

export interface ScopeReleaseTolerance {
  version: 1;
  maxAdverseChange: {
    contradictionsCaught: number;
    requirementCoverage: number;
    roundsToCompletion: number;
  };
}

export interface ScopeReleaseComparisonInput {
  baselineRelease: string;
  candidateRelease: string;
  rubricId: string;
  corpus: ScopingCorpus;
  baseline: ScopingReplay;
  candidate: ScopingReplay;
  tolerance: ScopeReleaseTolerance;
}

type MetricResult = 'within-tolerance' | 'regression' | 'incomparable';
type Metric = {
  baseline: { score: number | null; numerator: number; denominator: number };
  candidate: { score: number | null; numerator: number; denominator: number };
  change: number | null;
  result: MetricResult;
};

function invalid(): never {
  throw new Error('Invalid scoping release comparison');
}

function addSafe(total: number, value: number): number {
  const next = total + value;
  if (!Number.isSafeInteger(next)) invalid();
  return next;
}

function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200
  );
}

function compareMetric(
  baseline: Metric['baseline'],
  candidate: Metric['candidate'],
  maxAdverseChange: number,
  adverseNumerator: number,
): Metric {
  if (baseline.score === null || candidate.score === null) {
    return { baseline, candidate, change: null, result: 'incomparable' };
  }
  const change = candidate.score - baseline.score;
  const adverseChange = adverseNumerator / baseline.denominator;
  return {
    baseline,
    candidate,
    change,
    result: adverseChange > maxAdverseChange ? 'regression' : 'within-tolerance',
  };
}

/** Compare caller-supplied release outcomes over one validated, shared scoping corpus. */
export function compareScopingReleases(input: ScopeReleaseComparisonInput) {
  if (
    !input ||
    !identifier(input.baselineRelease) ||
    !identifier(input.candidateRelease) ||
    input.baselineRelease === input.candidateRelease ||
    !identifier(input.rubricId) ||
    !input.corpus ||
    input.tolerance?.version !== 1
  )
    invalid();

  const limits = input.tolerance.maxAdverseChange;
  if (
    !limits ||
    !['contradictionsCaught', 'requirementCoverage', 'roundsToCompletion'].every(
      (key) =>
        typeof limits[key as keyof typeof limits] === 'number' &&
        Number.isFinite(limits[key as keyof typeof limits]) &&
        limits[key as keyof typeof limits] >= 0,
    )
  )
    invalid();

  const baselineReport = scoreScopingReplay(input.corpus, input.baseline);
  const candidateReport = scoreScopingReplay(input.corpus, input.candidate);
  const baseline = baselineReport.aggregate;
  const candidate = candidateReport.aggregate;
  const caseCount = input.corpus.cases.length;
  const baselineRounds = baselineReport.cases.reduce(
    (sum, item) => addSafe(sum, item.roundsToCompletion ?? 0),
    0,
  );
  const candidateRounds = candidateReport.cases.reduce(
    (sum, item) => addSafe(sum, item.roundsToCompletion ?? 0),
    0,
  );

  const metrics = {
    contradictionsCaught: compareMetric(
      {
        score: baseline.contradictionsCaught,
        numerator: baseline.contradictionsCount,
        denominator: baseline.contradictionsExpected,
      },
      {
        score: candidate.contradictionsCaught,
        numerator: candidate.contradictionsCount,
        denominator: candidate.contradictionsExpected,
      },
      limits.contradictionsCaught,
      baseline.contradictionsCount - candidate.contradictionsCount,
    ),
    requirementCoverage: compareMetric(
      {
        score: baseline.requirementCoverage,
        numerator: baseline.requirementsCovered,
        denominator: baseline.requirementsExpected,
      },
      {
        score: candidate.requirementCoverage,
        numerator: candidate.requirementsCovered,
        denominator: candidate.requirementsExpected,
      },
      limits.requirementCoverage,
      baseline.requirementsCovered - candidate.requirementsCovered,
    ),
    roundsToCompletion: compareMetric(
      {
        score: baseline.meanRoundsToCompletion,
        numerator: baselineRounds,
        denominator: caseCount,
      },
      {
        score: candidate.meanRoundsToCompletion,
        numerator: candidateRounds,
        denominator: caseCount,
      },
      limits.roundsToCompletion,
      candidateRounds - baselineRounds,
    ),
  };
  const values = Object.values(metrics);
  const result = values.some((metric) => metric.result === 'regression')
    ? 'regression'
    : values.some((metric) => metric.result === 'incomparable')
      ? 'incomparable'
      : 'within-tolerance';

  return {
    version: 1 as const,
    baselineRelease: input.baselineRelease,
    candidateRelease: input.candidateRelease,
    rubricId: input.rubricId,
    fixtureVersion: input.corpus.version,
    tolerance: input.tolerance,
    metrics,
    result,
  };
}
