import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from './scope-release-comparison.js';
import { scoreScopingReplay } from './scoping-score.js';

export type ScopeCompletionState =
  'missing-replay-case' | 'explicitly-incomplete' | 'incomplete-replay-outcome';

export type ScopeCompletionCohortInput = ScopeReleaseComparisonInput;

/** Compare completion membership per case while retaining the existing release aggregates. */
export function reportScopingCompletionCohort(input: ScopeCompletionCohortInput) {
  const comparison = compareScopingReleases(input);
  const baselineScore = scoreScopingReplay(input.corpus, input.baseline);
  const candidateScore = scoreScopingReplay(input.corpus, input.candidate);
  const baselineReplay = new Map(input.baseline.cases.map((item) => [item.caseId, item]));
  const candidateReplay = new Map(input.candidate.cases.map((item) => [item.caseId, item]));
  const baselineCases = new Map(baselineScore.cases.map((item) => [item.caseId, item]));
  const candidateCases = new Map(candidateScore.cases.map((item) => [item.caseId, item]));

  const state = (
    replay: Map<string, ScopeReleaseComparisonInput['baseline']['cases'][number]>,
    scored: Map<string, (typeof baselineScore.cases)[number]>,
    caseId: string,
  ): ScopeCompletionState => {
    const outcome = replay.get(caseId);
    if (!outcome) return 'missing-replay-case';
    if (!outcome.completed) return 'explicitly-incomplete';
    if (scored.get(caseId)?.roundsToCompletion === null) return 'incomplete-replay-outcome';
    throw new Error('Invalid scoping completion cohort state');
  };

  const measuredOnBoth: {
    caseId: string;
    baselineRounds: number;
    candidateRounds: number;
    difference: number;
  }[] = [];
  const newlyMeasured: {
    caseId: string;
    baseline: ScopeCompletionState;
    candidateRounds: number;
  }[] = [];
  const noLongerMeasured: {
    caseId: string;
    baselineRounds: number;
    candidate: ScopeCompletionState;
  }[] = [];
  const unmeasuredOnBoth: {
    caseId: string;
    baseline: ScopeCompletionState;
    candidate: ScopeCompletionState;
  }[] = [];

  for (const item of input.corpus.cases) {
    const baselineRounds = baselineCases.get(item.id)?.roundsToCompletion;
    const candidateRounds = candidateCases.get(item.id)?.roundsToCompletion;
    if (
      baselineRounds !== null &&
      baselineRounds !== undefined &&
      candidateRounds !== null &&
      candidateRounds !== undefined
    ) {
      measuredOnBoth.push({
        caseId: item.id,
        baselineRounds,
        candidateRounds,
        difference: candidateRounds - baselineRounds,
      });
    } else if (
      baselineRounds === null &&
      candidateRounds !== null &&
      candidateRounds !== undefined
    ) {
      newlyMeasured.push({
        caseId: item.id,
        baseline: state(baselineReplay, baselineCases, item.id),
        candidateRounds,
      });
    } else if (
      baselineRounds !== null &&
      baselineRounds !== undefined &&
      candidateRounds === null
    ) {
      noLongerMeasured.push({
        caseId: item.id,
        baselineRounds,
        candidate: state(candidateReplay, candidateCases, item.id),
      });
    } else {
      unmeasuredOnBoth.push({
        caseId: item.id,
        baseline: state(baselineReplay, baselineCases, item.id),
        candidate: state(candidateReplay, candidateCases, item.id),
      });
    }
  }

  return {
    version: 1 as const,
    comparison,
    cohorts: { measuredOnBoth, newlyMeasured, noLongerMeasured, unmeasuredOnBoth },
  };
}
