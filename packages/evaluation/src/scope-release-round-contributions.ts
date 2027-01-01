import type { ScopingCorpus } from './scoping-corpus.js';
import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from './scope-release-comparison.js';
import { scoreScopingReplay, type ScopingReplay } from './scoping-score.js';

export type ScopeReleaseComparison = ReturnType<typeof compareScopingReleases>;
export type ScopeCaseMeasurementStatus = 'complete' | 'incomplete';

export interface ScopeReleaseRoundCaseContribution {
  caseId: string;
  baselineRounds: number;
  candidateRounds: number;
  roundChange: number;
}

export interface ScopeReleaseRoundContributionGroup {
  caseCount: number;
  caseIds: string[];
  baselineRounds: number;
  candidateRounds: number;
  roundChange: number;
  cases: ScopeReleaseRoundCaseContribution[];
}

export interface ScopeReleaseIncompleteRoundCase {
  caseId: string;
  baselineStatus: ScopeCaseMeasurementStatus;
  candidateStatus: ScopeCaseMeasurementStatus;
  baselineRounds: number | null;
  candidateRounds: number | null;
}

export interface ScopeReleaseIncompleteRoundGroup {
  caseCount: number;
  caseIds: string[];
  baselineRounds: number;
  candidateRounds: number;
  cases: ScopeReleaseIncompleteRoundCase[];
}

export interface ScopeReleaseRoundBreakdown {
  comparableCaseCount: number;
  incompleteCaseCount: number;
  totalCaseCount: number;
  comparableBaselineRounds: number;
  comparableCandidateRounds: number;
  comparableRoundChange: number;
  totalBaselineRounds: number;
  totalCandidateRounds: number;
  groups: {
    longer: ScopeReleaseRoundContributionGroup;
    shorter: ScopeReleaseRoundContributionGroup;
    unchanged: ScopeReleaseRoundContributionGroup;
    incomplete: ScopeReleaseIncompleteRoundGroup;
  };
}

export interface ScopeReleaseRoundContributionsReport {
  version: 1;
  comparison: ScopeReleaseComparison;
  rounds: ScopeReleaseRoundBreakdown;
}

const compareCaseId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function addSafe(total: number, value: number): number {
  const next = total + value;
  if (!Number.isSafeInteger(next)) throw new Error('Invalid scoping release comparison');
  return next;
}

function mapArrayOnce<T>(value: unknown, mapItem: (item: unknown) => T): unknown {
  if (!Array.isArray(value)) return value;
  const result: T[] = [];
  for (let i = 0; i < value.length; i++) result.push(mapItem(value[i]));
  return result;
}

function copyStringArray(value: unknown): unknown {
  return mapArrayOnce(value, (item) => item);
}

function snapshotCorpus(corpus: ScopingCorpus): ScopingCorpus {
  if (!isRecord(corpus)) return corpus;
  const version = corpus.version;
  const cases = mapArrayOnce(corpus.cases, (entry) => {
    if (!isRecord(entry)) return entry;
    return {
      id: entry.id,
      project: entry.project,
      answers: mapArrayOnce(entry.answers, (answer) =>
        isRecord(answer)
          ? {
              id: answer.id,
              question: answer.question,
              answer: answer.answer,
              rubric: answer.rubric,
            }
          : answer,
      ),
      requirements: mapArrayOnce(entry.requirements, (req) =>
        isRecord(req)
          ? {
              id: req.id,
              text: req.text,
              status: req.status,
              answerIds: copyStringArray(req.answerIds),
            }
          : req,
      ),
      contradictions: mapArrayOnce(entry.contradictions, (con) =>
        isRecord(con)
          ? {
              id: con.id,
              description: con.description,
              answerIds: copyStringArray(con.answerIds),
              resolution: con.resolution,
              resolutionAnswerId: con.resolutionAnswerId,
            }
          : con,
      ),
    };
  });
  return { version, cases } as ScopingCorpus;
}

function snapshotReplay(replay: ScopingReplay): ScopingReplay {
  if (!isRecord(replay)) return replay;
  const fixtureVersion = replay.fixtureVersion;
  const cases = mapArrayOnce(replay.cases, (entry) => {
    if (!isRecord(entry)) return entry;
    return {
      caseId: entry.caseId,
      completed: entry.completed,
      rounds: entry.rounds,
      requirements: mapArrayOnce(entry.requirements, (req) =>
        isRecord(req)
          ? {
              requirementId: req.requirementId,
              answerIds: copyStringArray(req.answerIds),
              covered: req.covered,
            }
          : req,
      ),
      contradictions: mapArrayOnce(entry.contradictions, (con) =>
        isRecord(con)
          ? {
              contradictionId: con.contradictionId,
              answerIds: copyStringArray(con.answerIds),
              caught: con.caught,
            }
          : con,
      ),
    };
  });
  return { fixtureVersion, cases } as ScopingReplay;
}

function snapshotInput(input: ScopeReleaseComparisonInput): ScopeReleaseComparisonInput {
  if (!isRecord(input)) return input;
  return {
    baselineRelease: input.baselineRelease,
    candidateRelease: input.candidateRelease,
    rubricId: input.rubricId,
    corpus: snapshotCorpus(input.corpus),
    baseline: snapshotReplay(input.baseline),
    candidate: snapshotReplay(input.candidate),
    tolerance: input.tolerance,
  };
}

function buildComparableGroup(
  cases: ScopeReleaseRoundCaseContribution[],
): ScopeReleaseRoundContributionGroup {
  const sorted = [...cases].sort((a, b) => compareCaseId(a.caseId, b.caseId));
  let baselineRounds = 0;
  let candidateRounds = 0;
  for (const item of sorted) {
    baselineRounds = addSafe(baselineRounds, item.baselineRounds);
    candidateRounds = addSafe(candidateRounds, item.candidateRounds);
  }
  return {
    caseCount: sorted.length,
    caseIds: sorted.map((item) => item.caseId),
    baselineRounds,
    candidateRounds,
    roundChange: candidateRounds - baselineRounds,
    cases: sorted,
  };
}

function buildIncompleteGroup(
  cases: ScopeReleaseIncompleteRoundCase[],
): ScopeReleaseIncompleteRoundGroup {
  const sorted = [...cases].sort((a, b) => compareCaseId(a.caseId, b.caseId));
  let baselineRounds = 0;
  let candidateRounds = 0;
  for (const item of sorted) {
    baselineRounds = addSafe(baselineRounds, item.baselineRounds ?? 0);
    candidateRounds = addSafe(candidateRounds, item.candidateRounds ?? 0);
  }
  return {
    caseCount: sorted.length,
    caseIds: sorted.map((item) => item.caseId),
    baselineRounds,
    candidateRounds,
    cases: sorted,
  };
}

/**
 * Explain the rounds-to-completion aggregate of a scoping release comparison by grouping
 * paired complete cases into longer, shorter, and unchanged sets while keeping incomplete
 * cases separately identifiable.
 */
export function compareScopingReleaseRoundContributions(
  input: ScopeReleaseComparisonInput,
): ScopeReleaseRoundContributionsReport {
  const snapped = snapshotInput(input);
  const comparison = compareScopingReleases(snapped);
  const baseline = scoreScopingReplay(snapped.corpus, snapped.baseline);
  const candidate = scoreScopingReplay(snapped.corpus, snapped.candidate);

  const longerCases: ScopeReleaseRoundCaseContribution[] = [];
  const shorterCases: ScopeReleaseRoundCaseContribution[] = [];
  const unchangedCases: ScopeReleaseRoundCaseContribution[] = [];
  const incompleteCases: ScopeReleaseIncompleteRoundCase[] = [];

  for (let i = 0; i < baseline.cases.length; i++) {
    const baselineCase = baseline.cases[i]!;
    const candidateCase = candidate.cases[i]!;
    if (baselineCase.status !== 'complete' || candidateCase.status !== 'complete') {
      incompleteCases.push({
        caseId: baselineCase.caseId,
        baselineStatus: baselineCase.status,
        candidateStatus: candidateCase.status,
        baselineRounds: baselineCase.roundsToCompletion,
        candidateRounds: candidateCase.roundsToCompletion,
      });
      continue;
    }

    const baselineRounds = baselineCase.roundsToCompletion!;
    const candidateRounds = candidateCase.roundsToCompletion!;
    const roundChange = candidateRounds - baselineRounds;
    const entry: ScopeReleaseRoundCaseContribution = {
      caseId: baselineCase.caseId,
      baselineRounds,
      candidateRounds,
      roundChange,
    };

    if (roundChange > 0) longerCases.push(entry);
    else if (roundChange < 0) shorterCases.push(entry);
    else unchangedCases.push(entry);
  }

  const longer = buildComparableGroup(longerCases);
  const shorter = buildComparableGroup(shorterCases);
  const unchanged = buildComparableGroup(unchangedCases);
  const incomplete = buildIncompleteGroup(incompleteCases);

  const comparableCaseCount = longer.caseCount + shorter.caseCount + unchanged.caseCount;
  const incompleteCaseCount = incomplete.caseCount;
  const totalCaseCount = comparableCaseCount + incompleteCaseCount;
  const comparableBaselineRounds = addSafe(
    addSafe(longer.baselineRounds, shorter.baselineRounds),
    unchanged.baselineRounds,
  );
  const comparableCandidateRounds = addSafe(
    addSafe(longer.candidateRounds, shorter.candidateRounds),
    unchanged.candidateRounds,
  );
  const comparableRoundChange = comparableCandidateRounds - comparableBaselineRounds;
  const totalBaselineRounds = addSafe(comparableBaselineRounds, incomplete.baselineRounds);
  const totalCandidateRounds = addSafe(comparableCandidateRounds, incomplete.candidateRounds);

  const roundsMetric = comparison.metrics.roundsToCompletion;
  if (
    totalCaseCount !== roundsMetric.baseline.denominator ||
    totalCaseCount !== roundsMetric.candidate.denominator ||
    totalBaselineRounds !== roundsMetric.baseline.numerator ||
    totalCandidateRounds !== roundsMetric.candidate.numerator
  ) {
    throw new Error('Scoping release round contributions failed to reconcile with comparison');
  }

  return {
    version: 1,
    comparison,
    rounds: {
      comparableCaseCount,
      incompleteCaseCount,
      totalCaseCount,
      comparableBaselineRounds,
      comparableCandidateRounds,
      comparableRoundChange,
      totalBaselineRounds,
      totalCandidateRounds,
      groups: {
        longer,
        shorter,
        unchanged,
        incomplete,
      },
    },
  };
}
