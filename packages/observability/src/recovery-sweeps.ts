type RecoveryOutcome = 'admitted' | 'reused' | 'unresolved' | 'snapshot-mismatch';

/** The caller owns ordering, deduplication, completeness and continuity verification. */
export type RecoverySweep =
  | { readonly evidence: 'complete'; readonly outcomes: readonly RecoveryOutcome[] }
  | { readonly evidence: 'incomplete' | 'unavailable' };

export type RecoverySweepSummary =
  | {
      readonly evidence: 'complete';
      readonly missedPullRequests: number;
      readonly twoPositiveEligible: boolean;
    }
  | {
      readonly evidence: 'incomplete' | 'unavailable';
      readonly missedPullRequests: null;
      readonly twoPositiveEligible: null;
    };

/**
 * Reduce one caller-ordered sweep. `consecutiveWithPrevious` is an explicit
 * caller assertion; this function does not infer ordering or deduplicate outcomes.
 * Eligibility is passive and is not an alert. Incomplete evidence breaks a pair.
 */
export function summarizeRecoverySweep(
  previous: RecoverySweepSummary | null,
  sweep: RecoverySweep,
  consecutiveWithPrevious: boolean,
): RecoverySweepSummary {
  if (typeof consecutiveWithPrevious !== 'boolean')
    throw new TypeError('Continuity must be explicit');
  if (sweep.evidence === 'incomplete' || sweep.evidence === 'unavailable') {
    return { evidence: sweep.evidence, missedPullRequests: null, twoPositiveEligible: null };
  }
  if (sweep.evidence !== 'complete' || !Array.isArray(sweep.outcomes)) {
    throw new TypeError('Invalid sweep evidence');
  }
  let missedPullRequests = 0;
  for (const outcome of sweep.outcomes) {
    if (outcome === 'admitted') missedPullRequests++;
    else if (outcome !== 'reused' && outcome !== 'unresolved' && outcome !== 'snapshot-mismatch') {
      throw new TypeError('Invalid recovery outcome');
    }
  }
  return {
    evidence: 'complete',
    missedPullRequests,
    twoPositiveEligible:
      consecutiveWithPrevious &&
      previous?.evidence === 'complete' &&
      previous.missedPullRequests > 0 &&
      missedPullRequests > 0,
  };
}
