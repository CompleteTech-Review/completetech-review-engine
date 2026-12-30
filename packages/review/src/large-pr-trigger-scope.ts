import { executeOfflineLargePrReview, type OfflineLargePrSnapshot } from './large-pr-offline.js';
import type { ReviewInput } from './types.js';

export interface ScopedOfflineLargePrSnapshot extends OfflineLargePrSnapshot {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
}

/** An independently authorized observation bound to one current PR head. */
export interface OfflineLargePrTriggerObservation {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  readonly authorized: boolean;
}

/** Runs the offline mock review only when snapshot and trigger scopes are bound to the review. */
export async function executeScopedOfflineLargePrReview(
  snapshot: ScopedOfflineLargePrSnapshot,
  review: Omit<ReviewInput, 'files'>,
  maxChangedLinesAuto: number,
  trigger?: OfflineLargePrTriggerObservation,
) {
  if (!sameScope(snapshot, review)) throw new Error('Snapshot scope mismatch');

  const approved =
    trigger?.authorized === true &&
    trigger.tenantId === snapshot.tenantId &&
    trigger.repository === snapshot.repository &&
    trigger.pullRequestNumber === snapshot.pullRequestNumber &&
    trigger.headSha === snapshot.headSha;

  return executeOfflineLargePrReview(snapshot, review, maxChangedLinesAuto, {
    headSha: snapshot.headSha,
    approved,
  });
}

function sameScope(
  snapshot: ScopedOfflineLargePrSnapshot,
  review: Pick<ReviewInput, 'tenantId' | 'repository' | 'pullRequestNumber' | 'headSha'>,
): boolean {
  return (
    snapshot.tenantId === review.tenantId &&
    snapshot.repository === review.repository &&
    snapshot.pullRequestNumber === review.pullRequestNumber &&
    snapshot.headSha === review.headSha
  );
}
