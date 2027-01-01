import { compareScopingReleaseCaseDeltas } from './scope-case-release-deltas.js';
import type { ScopeReleaseComparisonInput } from './scope-release-comparison.js';

export interface ScopingRequirementAttribution {
  requirementId: string;
  answerIds: string[];
}

export interface ScopingContradictionAttribution {
  contradictionId: string;
  resolutionAnswerId: string;
  conflictingAnswerIds: string[];
}

export interface ScopingCaseAnswerAttribution {
  caseId: string;
  newlyMissedRequirements: ScopingRequirementAttribution[] | null;
  recoveredRequirements: ScopingRequirementAttribution[] | null;
  newlyMissedContradictions: ScopingContradictionAttribution[] | null;
  recoveredContradictions: ScopingContradictionAttribution[] | null;
}

/** Attribute changed labels to their case-local answer IDs while retaining the gate report. */
export function compareScopingReleaseAnswerAttribution(input: ScopeReleaseComparisonInput) {
  const { comparison, cases: deltas } = compareScopingReleaseCaseDeltas(input);
  const corpusCases = new Map(input.corpus.cases.map((item) => [item.id, item]));
  const cases: ScopingCaseAnswerAttribution[] = deltas.map((delta) => {
    const item = corpusCases.get(delta.caseId)!;
    if (
      delta.newlyMissedRequirementIds === null ||
      delta.recoveredRequirementIds === null ||
      delta.newlyMissedContradictionIds === null ||
      delta.recoveredContradictionIds === null
    ) {
      return {
        caseId: delta.caseId,
        newlyMissedRequirements: null,
        recoveredRequirements: null,
        newlyMissedContradictions: null,
        recoveredContradictions: null,
      };
    }

    const requirements = new Map(item.requirements.map((entry) => [entry.id, entry.answerIds]));
    const contradictions = new Map(item.contradictions.map((entry) => [entry.id, entry]));
    const requirementAttributions = (ids: string[]): ScopingRequirementAttribution[] =>
      ids.map((requirementId) => ({
        requirementId,
        answerIds: [...requirements.get(requirementId)!].sort(),
      }));
    const contradictionAttributions = (ids: string[]): ScopingContradictionAttribution[] =>
      ids.map((contradictionId) => {
        const entry = contradictions.get(contradictionId)!;
        return {
          contradictionId,
          resolutionAnswerId: entry.resolutionAnswerId,
          conflictingAnswerIds: [...entry.answerIds].sort(),
        };
      });

    return {
      caseId: delta.caseId,
      newlyMissedRequirements: requirementAttributions(delta.newlyMissedRequirementIds),
      recoveredRequirements: requirementAttributions(delta.recoveredRequirementIds),
      newlyMissedContradictions: contradictionAttributions(delta.newlyMissedContradictionIds),
      recoveredContradictions: contradictionAttributions(delta.recoveredContradictionIds),
    };
  });

  return { comparison, cases };
}
