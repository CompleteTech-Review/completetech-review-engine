import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from './scope-release-comparison.js';
import { scoreScopingReplay } from './scoping-score.js';

export interface ScopeRubricMetricSide {
  count: number | null;
  score: number | null;
}

export interface ScopeRubricMetricBreakdown {
  expected: number;
  sharedExpected: number;
  baseline: ScopeRubricMetricSide;
  candidate: ScopeRubricMetricSide;
  change: number | null;
}

export interface ScopeRubricBreakdownEntry {
  rubric: string;
  requirements: ScopeRubricMetricBreakdown;
  contradictions: ScopeRubricMetricBreakdown;
}

export interface ScopeRubricOverlapSummary {
  overlappingRequirementCount: number;
  overlappingContradictionCount: number;
  rubricRequirementSubtotalSum: number;
  globalRequirementExpected: number;
  rubricContradictionSubtotalSum: number;
  globalContradictionExpected: number;
  hasOverlap: boolean;
}

export interface ScopeCaseRoundsBreakdown {
  caseId: string;
  baselineRounds: number | null;
  candidateRounds: number | null;
  change: number | null;
}

interface MetricAccumulator {
  expected: number;
  sharedExpected: number;
  baselineCount: number;
  candidateCount: number;
  baselineComplete: boolean;
  candidateComplete: boolean;
}

interface RubricAccumulator {
  requirements: MetricAccumulator;
  contradictions: MetricAccumulator;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyMetric(): MetricAccumulator {
  return {
    expected: 0,
    sharedExpected: 0,
    baselineCount: 0,
    candidateCount: 0,
    baselineComplete: true,
    candidateComplete: true,
  };
}

function getOrCreateRubric(map: Map<string, RubricAccumulator>, rubric: string): RubricAccumulator {
  let entry = map.get(rubric);
  if (!entry) {
    entry = { requirements: emptyMetric(), contradictions: emptyMetric() };
    map.set(rubric, entry);
  }
  return entry;
}

function missingEvidence(): never {
  throw new Error('Missing scoping answer evidence');
}

function resolveRubrics(answerIds: string[], answersById: Map<string, string>): string[] {
  if (!Array.isArray(answerIds) || answerIds.length === 0) missingEvidence();
  const unique = new Set<string>();
  for (const answerId of answerIds) {
    const rubric = answersById.get(answerId);
    if (!rubric) missingEvidence();
    unique.add(rubric);
  }
  return [...unique].sort(compareText);
}

function finalizeMetric(acc: MetricAccumulator): ScopeRubricMetricBreakdown {
  const baseline: ScopeRubricMetricSide = acc.baselineComplete
    ? {
        count: acc.baselineCount,
        score: acc.expected > 0 ? acc.baselineCount / acc.expected : null,
      }
    : { count: null, score: null };
  const candidate: ScopeRubricMetricSide = acc.candidateComplete
    ? {
        count: acc.candidateCount,
        score: acc.expected > 0 ? acc.candidateCount / acc.expected : null,
      }
    : { count: null, score: null };
  const change =
    baseline.score !== null && candidate.score !== null ? candidate.score - baseline.score : null;

  return {
    expected: acc.expected,
    sharedExpected: acc.sharedExpected,
    baseline,
    candidate,
    change,
  };
}

/**
 * Explain an offline scoping release comparison by the corpus's answer rubric labels.
 * Keeps `compareScopingReleases` output unchanged and keeps completion rounds at case level.
 */
export function compareScopingRubricReleaseBreakdown(input: ScopeReleaseComparisonInput) {
  const comparison = compareScopingReleases(input);
  const baselineReport = scoreScopingReplay(input.corpus, input.baseline);
  const candidateReport = scoreScopingReplay(input.corpus, input.candidate);
  const baselineInputs = new Map(input.baseline.cases.map((item) => [item.caseId, item]));
  const candidateInputs = new Map(input.candidate.cases.map((item) => [item.caseId, item]));

  const byRubric = new Map<string, RubricAccumulator>();
  let overlappingRequirementCount = 0;
  let overlappingContradictionCount = 0;
  let globalRequirementExpected = 0;
  let globalContradictionExpected = 0;

  const caseRounds: ScopeCaseRoundsBreakdown[] = input.corpus.cases.map((scopingCase, index) => {
    const baselineCase = baselineReport.cases[index]!;
    const candidateCase = candidateReport.cases[index]!;
    const baselineInput = baselineInputs.get(scopingCase.id);
    const candidateInput = candidateInputs.get(scopingCase.id);
    const baselineComplete = baselineCase.status === 'complete';
    const candidateComplete = candidateCase.status === 'complete';

    const answersById = new Map<string, string>();
    for (const answer of scopingCase.answers) {
      if (typeof answer.rubric === 'string' && answer.rubric.trim().length > 0) {
        answersById.set(answer.id, answer.rubric);
      }
    }

    const baselineRequirements = new Map(
      (baselineInput?.requirements ?? []).map((item) => [item.requirementId, item.covered]),
    );
    const candidateRequirements = new Map(
      (candidateInput?.requirements ?? []).map((item) => [item.requirementId, item.covered]),
    );
    const baselineContradictions = new Map(
      (baselineInput?.contradictions ?? []).map((item) => [item.contradictionId, item.caught]),
    );
    const candidateContradictions = new Map(
      (candidateInput?.contradictions ?? []).map((item) => [item.contradictionId, item.caught]),
    );

    for (const requirement of scopingCase.requirements) {
      globalRequirementExpected++;
      const rubrics = resolveRubrics(requirement.answerIds, answersById);
      const shared = rubrics.length > 1;
      if (shared) overlappingRequirementCount++;
      for (const rubric of rubrics) {
        const acc = getOrCreateRubric(byRubric, rubric).requirements;
        acc.expected++;
        if (shared) acc.sharedExpected++;
        if (baselineComplete) {
          if (baselineRequirements.get(requirement.id)) acc.baselineCount++;
        } else {
          acc.baselineComplete = false;
        }
        if (candidateComplete) {
          if (candidateRequirements.get(requirement.id)) acc.candidateCount++;
        } else {
          acc.candidateComplete = false;
        }
      }
    }

    for (const contradiction of scopingCase.contradictions) {
      globalContradictionExpected++;
      const rubrics = resolveRubrics(contradiction.answerIds, answersById);
      const shared = rubrics.length > 1;
      if (shared) overlappingContradictionCount++;
      for (const rubric of rubrics) {
        const acc = getOrCreateRubric(byRubric, rubric).contradictions;
        acc.expected++;
        if (shared) acc.sharedExpected++;
        if (baselineComplete) {
          if (baselineContradictions.get(contradiction.id)) acc.baselineCount++;
        } else {
          acc.baselineComplete = false;
        }
        if (candidateComplete) {
          if (candidateContradictions.get(contradiction.id)) acc.candidateCount++;
        } else {
          acc.candidateComplete = false;
        }
      }
    }

    const baselineRounds = baselineCase.roundsToCompletion;
    const candidateRounds = candidateCase.roundsToCompletion;
    return {
      caseId: scopingCase.id,
      baselineRounds,
      candidateRounds,
      change:
        baselineRounds !== null && candidateRounds !== null
          ? candidateRounds - baselineRounds
          : null,
    };
  });

  const rubrics: ScopeRubricBreakdownEntry[] = [...byRubric.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([rubric, acc]) => ({
      rubric,
      requirements: finalizeMetric(acc.requirements),
      contradictions: finalizeMetric(acc.contradictions),
    }));

  const rubricRequirementSubtotalSum = rubrics.reduce(
    (sum, entry) => sum + entry.requirements.expected,
    0,
  );
  const rubricContradictionSubtotalSum = rubrics.reduce(
    (sum, entry) => sum + entry.contradictions.expected,
    0,
  );

  const overlap: ScopeRubricOverlapSummary = {
    overlappingRequirementCount,
    overlappingContradictionCount,
    rubricRequirementSubtotalSum,
    globalRequirementExpected,
    rubricContradictionSubtotalSum,
    globalContradictionExpected,
    hasOverlap: overlappingRequirementCount > 0 || overlappingContradictionCount > 0,
  };

  return { comparison, rubrics, overlap, caseRounds };
}
