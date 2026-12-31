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

function snapshot<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('Invalid scoping release comparison');
  seen.add(value);

  if (Array.isArray(value)) {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const copy: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = descriptors[String(index)];
      if (!descriptor || !('value' in descriptor))
        throw new Error('Invalid scoping release comparison');
      copy.push(snapshot(descriptor.value, seen));
    }
    if (Reflect.ownKeys(descriptors).some((key) => key !== 'length' && key !== String(Number(key))))
      throw new Error('Invalid scoping release comparison');
    seen.delete(value);
    return copy as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error('Invalid scoping release comparison');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const copy: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string' || !('value' in descriptors[key]!))
      throw new Error('Invalid scoping release comparison');
    copy[key] = snapshot(descriptors[key]!.value, seen);
  }
  seen.delete(value);
  return copy as T;
}

/** Keep the aggregate gate report and explain changes by fictional corpus case. */
export function compareScopingReleaseCaseDeltas(input: ScopeReleaseComparisonInput) {
  const owned = snapshot(input);
  const comparison = compareScopingReleases(owned);
  comparison.tolerance = input.tolerance;
  const baseline = scoreScopingReplay(owned.corpus, owned.baseline);
  const candidate = scoreScopingReplay(owned.corpus, owned.candidate);
  const baselineInputs = new Map(owned.baseline.cases.map((item) => [item.caseId, item]));
  const candidateInputs = new Map(owned.candidate.cases.map((item) => [item.caseId, item]));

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

  const pairedComplete = baseline.cases.flatMap((baselineCase, index) => {
    const candidateCase = candidate.cases[index]!;
    return baselineCase.status === 'complete' && candidateCase.status === 'complete'
      ? [{ baselineCase, candidateCase, delta: cases[index]! }]
      : [];
  });
  const namedRequirementMisses = pairedComplete.reduce(
    (sum, item) => sum + item.delta.newlyMissedRequirementIds!.length,
    0,
  );
  const namedRequirementRecoveries = pairedComplete.reduce(
    (sum, item) => sum + item.delta.recoveredRequirementIds!.length,
    0,
  );
  const requirementCountChange = pairedComplete.reduce(
    (sum, item) =>
      sum + item.candidateCase.requirementsCovered - item.baselineCase.requirementsCovered,
    0,
  );
  const namedContradictionMisses = pairedComplete.reduce(
    (sum, item) => sum + item.delta.newlyMissedContradictionIds!.length,
    0,
  );
  const namedContradictionRecoveries = pairedComplete.reduce(
    (sum, item) => sum + item.delta.recoveredContradictionIds!.length,
    0,
  );
  const contradictionCountChange = pairedComplete.reduce(
    (sum, item) =>
      sum + item.candidateCase.contradictionsCount - item.baselineCase.contradictionsCount,
    0,
  );
  if (
    namedRequirementRecoveries - namedRequirementMisses !== requirementCountChange ||
    namedContradictionRecoveries - namedContradictionMisses !== contradictionCountChange
  )
    throw new Error('Invalid scoping release comparison');

  return { comparison, cases };
}
