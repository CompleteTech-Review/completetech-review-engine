import type { WorkflowHandoff } from '@ctr/queue';
import type { ReviewTransportStatus } from '@ctr/db';

/** Background scan only. Failure or an unverified/unknown service result leaves the run untouched. */
export async function reconcileReviewTransports(
  store: {
    candidates(after: string | undefined, signal?: AbortSignal): Promise<WorkflowHandoff[]>;
    reconcile(
      handoff: WorkflowHandoff,
      status: ReviewTransportStatus,
      signal?: AbortSignal,
    ): Promise<unknown>;
  },
  temporal: {
    terminalStatus(
      handoff: WorkflowHandoff,
      signal?: AbortSignal,
    ): Promise<ReviewTransportStatus | undefined>;
  },
  signal: AbortSignal,
  diagnostic: (state: 'unavailable' | 'recovered') => void = (state) =>
    console.warn(JSON.stringify({ kind: 'review_transport_reconciliation', state })),
): Promise<void> {
  let unavailable = false;
  let after: string | undefined;
  while (!signal.aborted) {
    let failed = false;
    try {
      const page = await store.candidates(after, signal);
      for (const handoff of page) {
        signal.throwIfAborted();
        try {
          const status = await temporal.terminalStatus(handoff, signal);
          signal.throwIfAborted();
          if (status) await store.reconcile(handoff, status, signal);
        } catch {
          failed = true;
          // One unavailable or conflicting execution must not starve other runs.
        }
      }
      after = page.length === 50 ? page[page.length - 1]?.runId : undefined;
    } catch {
      // Keep worker service operational if its role lacks the new capability.
      // No review outcome is inferred from an inaccessible database.
      failed = true;
      after = undefined;
    }
    if (signal.aborted) break;
    if (failed !== unavailable) {
      unavailable = failed;
      diagnostic(failed ? 'unavailable' : 'recovered');
    }
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, 5_000);
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
    });
  }
}
