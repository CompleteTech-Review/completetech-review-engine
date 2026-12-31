import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from './scope-release-comparison.js';
import { scoreScopingReplay } from './scoping-score.js';

export interface ScopeCaseReleaseDelta {
  caseId: string;
  newlyMissedRequirementIds: string[] | null;
  recoveredRequirementIds: string[] | null;
  newlyMissedContradictionIds: string[] | null;
  recoveredContradictionIds: string[] | null;
  roundsToCompletionChange: number | null;
}

/** Keep the aggregate gate report and explain changes by fictional corpus case. */
export function compareScopingReleaseCaseDeltas(input: ScopeReleaseComparisonInput) {
  const comparison = compareScopingReleases(input);
  const baseline = scoreScopingReplay(input.corpus, input.baseline);
  const candidate = scoreScopingReplay(input.corpus, input.candidate);
  const baselineInputs = new Map(input.baseline.cases.map((item) => [item.caseId, item]));
  const candidateInputs = new Map(input.candidate.cases.map((item) => [item.caseId, item]));

  const cases: ScopeCaseReleaseDelta[] = baseline.cases.map((baselineCase, index) => {
    const candidateCase = candidate.cases[index]!;
    const baselineInput = baselineInputs.get(baselineCase.caseId);
    const candidateInput = candidateInputs.get(candidateCase.caseId);
    if (baselineCase.status !== 'complete' || candidateCase.status !== 'complete') {
      return {
        caseId: baselineCase.caseId,
        newlyMissedRequirementIds: null,
        recoveredRequirementIds: null,
        newlyMissedContradictionIds: null,
        recoveredContradictionIds: null,
        roundsToCompletionChange: null,
      };
    }

    const baselineRequirements = new Map(
      baselineInput!.requirements.map((item) => [item.requirementId, item.covered]),
    );
    const candidateRequirements = new Map(
      candidateInput!.requirements.map((item) => [item.requirementId, item.covered]),
    );
    const baselineContradictions = new Map(
      baselineInput!.contradictions.map((item) => [item.contradictionId, item.caught]),
    );
    const candidateContradictions = new Map(
      candidateInput!.contradictions.map((item) => [item.contradictionId, item.caught]),
    );

    return {
      caseId: baselineCase.caseId,
      newlyMissedRequirementIds: [...baselineRequirements]
        .filter(([id, covered]) => covered && candidateRequirements.get(id) === false)
        .map(([id]) => id)
        .sort(),
      recoveredRequirementIds: [...baselineRequirements]
        .filter(([id, covered]) => !covered && candidateRequirements.get(id) === true)
        .map(([id]) => id)
        .sort(),
      newlyMissedContradictionIds: [...baselineContradictions]
        .filter(([id, caught]) => caught && candidateContradictions.get(id) === false)
        .map(([id]) => id)
        .sort(),
      recoveredContradictionIds: [...baselineContradictions]
        .filter(([id, caught]) => !caught && candidateContradictions.get(id) === true)
        .map(([id]) => id)
        .sort(),
      roundsToCompletionChange:
        candidateCase.roundsToCompletion! - baselineCase.roundsToCompletion!,
    };
  });

  return { comparison, cases };
}
