import type { Review } from './data';

const queuedStates = new Set(['admitted', 'queued']);
const activeStates = new Set(['running', 'verifying', 'awaiting_developer']);
const completedStates = new Set(['completed']);
const blockedStates = new Set(['blocked']);

export function ReviewStateSummary({ reviews }: { reviews: readonly Review[] }) {
  const counts = { queued: 0, active: 0, completed: 0, blocked: 0, unknown: 0 };
  for (const review of reviews) {
    if (queuedStates.has(review.status)) counts.queued++;
    else if (activeStates.has(review.status)) counts.active++;
    else if (completedStates.has(review.status)) counts.completed++;
    else if (blockedStates.has(review.status)) counts.blocked++;
    else counts.unknown++;
  }
  return (
    <p aria-atomic="true" aria-live="polite">
      Review outcomes in displayed list: queued {counts.queued}, active {counts.active}, completed{' '}
      {counts.completed}, blocked {counts.blocked}, unknown {counts.unknown}.
    </p>
  );
}
