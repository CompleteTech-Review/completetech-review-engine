import type { RecoveryRuntimeMeasurements } from './measurements.js';
import type { RecoverySweepSummary } from './recovery-sweeps.js';

/** Structurally compatible with the worker's SweepResult. */
export interface SweepReport {
  readonly admitted: number;
  readonly reused: number;
  readonly failed: number;
}

/** One instance per ordered, non-overlapping sweep stream. State is process-local. */
export function createSweepReporter(
  measurements: Pick<RecoveryRuntimeMeasurements, 'recordRecoverySweep'>,
  alert: (event: { readonly missedPullRequests: number }) => void | Promise<void>,
): (result: SweepReport) => Promise<void> {
  let previous: RecoverySweepSummary | null = null;
  return (result) => {
    if (
      !result ||
      ![result.admitted, result.reused, result.failed].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      )
    ) {
      previous = null;
      throw new TypeError('Invalid sweep result');
    }
    const summary: RecoverySweepSummary =
      result.failed > 0
        ? { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null }
        : {
            evidence: 'complete',
            missedPullRequests: result.admitted,
            twoPositiveEligible:
              previous?.evidence === 'complete' &&
              previous.missedPullRequests > 0 &&
              result.admitted > 0,
          };
    previous = summary;
    measurements.recordRecoverySweep(summary);
    return summary.evidence === 'complete' && summary.twoPositiveEligible
      ? Promise.resolve().then(() => alert({ missedPullRequests: summary.missedPullRequests }))
      : Promise.resolve();
  };
}
